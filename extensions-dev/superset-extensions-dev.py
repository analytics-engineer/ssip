"""Run `superset-extensions dev` with read-only file events ignored.

apache-superset-extensions-cli 0.1.0rc3 rebuilds on *any* watchdog event. On Linux,
watchdog >= 6 (inotify) also reports file reads ("opened", "closed_no_write"), so every
build, which reads the sources and node_modules, triggers the next one: an endless loop.
Here read-only events are dropped before they reach the CLI's frontend and backend
handlers; every other event is passed on unchanged.

The CLI also runs a full build for each event, one after another. An editor's atomic save
(write "<file>.tmp.<id>", then rename it to "<file>") gives several events: the temp file's
created/modified, the rename and the folder's modified. These queued builds keep the bundle
missing for a while, so events of folders and of temp files are dropped too: the rename
onto the real file is the one that triggers the build.
"""
import os
import sys

from superset_extensions_cli import cli

READ_ONLY_EVENTS = {"opened", "closed_no_write"}


def _is_temp_file(path) -> bool:
    return ".tmp." in os.path.basename(os.fsdecode(path))


class _SkipReadEvents:
    def __init__(self, handler):
        self._handler = handler

    def dispatch(self, event):
        if event.event_type in READ_ONLY_EVENTS or event.is_directory:
            return
        # for a rename, what matters is the name it ends with
        path = event.dest_path if event.event_type == "moved" else event.src_path
        if _is_temp_file(path):
            return
        self._handler.dispatch(event)


class Observer(cli.Observer):
    def schedule(self, event_handler, path, **kwargs):
        return super().schedule(_SkipReadEvents(event_handler), path, **kwargs)


cli.Observer = Observer

if __name__ == "__main__":
    sys.exit(cli.app(["dev", *sys.argv[1:]]))
