# SPDX-License-Identifier: GPL-3.0-or-later
"""Point a fresh install at the empty Calibre library prepared in app data."""

import os


def bind_prepared_library():
    from cps import calibre_db, config, logger, ub

    library = os.environ.get("CALIBRE_LIBRARY_DIR", "").strip()
    log = logger.create()
    if not library or config.config_calibre_dir:
        return
    metadata = os.path.join(library, "metadata.db")
    if not os.path.isfile(metadata) or not os.access(metadata, os.W_OK):
        log.info("prepared library was not bound (%s)", metadata)
        return
    config.config_calibre_dir = library
    config.save()
    calibre_db.update_config(config, library, ub.app_DB_path)
    log.info("using prepared library at %s", library)
