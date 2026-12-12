"""Run `superset-extensions dev` with read-only file events ignored.

apache-superset-extensions-cli 0.1.0rc3 rebuilds on *any* watchdog event. On Linux,
watchdog >= 6 (inotify) also reports file reads ("opened", "closed_no_write"), so every
build, which reads the sources and node_modules, triggers the next one: an endless loop.
Here read-only events are dropped before they reach the CLI's frontend and backend
handlers; every other event is passed on unchanged.
"""
import sys

from superset_extensions_cli import cli

READ_ONLY_EVENTS = {"opened", "closed_no_write"}


class _SkipReadEvents:
    def __init__(self, handler):
        self._handler = handler

    def dispatch(self, event):
        if event.event_type not in READ_ONLY_EVENTS:
            self._handler.dispatch(event)


class Observer(cli.Observer):
    def schedule(self, event_handler, path, **kwargs):
        return super().schedule(_SkipReadEvents(event_handler), path, **kwargs)


cli.Observer = Observer

if __name__ == "__main__":
    sys.exit(cli.app(["dev", *sys.argv[1:]]))
