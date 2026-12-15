"""Keep the service answering while a request waits on the database.

Almost every route here is an `async def` that reads its JSON body and then
calls psycopg, which is synchronous. In an `async def` that call runs ON the
event loop, so while one request waits on Postgres nothing else is served:
not the web app's files, not /health, not another teacher's sign-in. With one
uvicorn worker, a desktop pushing a batch of records held the whole school
portal still for as long as the batch took, and the push itself ran past the
desktop's twenty-second timeout.

The fix is made where routes are registered. Each `async def` endpoint is
wrapped so that the request body is read on the event loop (the only await
these handlers make) and the endpoint then runs in a worker thread with its own
loop. The handlers themselves are unchanged; plain `def` routes already run in
the thread pool and are left as they are.

`Router` is used in place of FastAPI's APIRouter by every router module, and
`install` does the same for the routes main.py adds to the app directly. Both
go through `add_api_route`, the one door every route comes in by, so a route
added later is covered without anybody having to remember this.
"""
import asyncio
import functools
import inspect

from fastapi import APIRouter
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request


def _offloaded(endpoint):
    @functools.wraps(endpoint)
    async def wrapper(*args, **kwargs):
        # The body is the one thing that must be read on the server's own
        # loop. Starlette keeps it on the Request, so the handler's own
        # `await request.json()` in the thread finds it already there.
        for value in (*args, *kwargs.values()):
            if isinstance(value, Request) and value.method not in ("GET", "HEAD"):
                await value.body()
        return await run_in_threadpool(lambda: asyncio.run(endpoint(*args, **kwargs)))
    return wrapper


def _wrap(endpoint):
    if not inspect.iscoroutinefunction(endpoint) or getattr(endpoint, "_edusoft_offloaded", False):
        return endpoint
    wrapped = _offloaded(endpoint)
    wrapped._edusoft_offloaded = True
    return wrapped


class Router(APIRouter):
    """APIRouter whose `async def` routes run off the event loop."""

    def add_api_route(self, path, endpoint, **kwargs):
        return super().add_api_route(path, _wrap(endpoint), **kwargs)


def install(app):
    """The same, for routes declared on the app itself. Call it straight
    after creating the app, before any route is added."""
    original = app.router.add_api_route

    def add_api_route(path, endpoint, **kwargs):
        return original(path, _wrap(endpoint), **kwargs)

    app.router.add_api_route = add_api_route
    return app
