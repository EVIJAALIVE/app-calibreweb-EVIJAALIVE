# SPDX-License-Identifier: GPL-3.0-or-later
"""JSON calls for the Dopame manager, plus four library tools."""

import base64
import os
import re
import sqlite3
import zipfile
from datetime import datetime, timezone
from io import BytesIO

from flask import Blueprint, Response, abort, jsonify, redirect, request, url_for
from markupsafe import Markup
from werkzeug.datastructures import FileStorage
from werkzeug.security import check_password_hash

from cps import calibre_db, config, db, helper, logger, ub
from cps.cw_login import current_user, login_user
from cps.editbooks import (
    create_book_on_upload,
    edit_book_comments,
    file_handling_on_upload,
    handle_author_on_edit,
    handle_title_on_edit,
    move_coverfile,
)
from cps.render_template import render_title_template
from cps.string_helper import strip_whitespaces
from cps.usermanagement import login_required_if_no_ano

log = logger.create()
bp = Blueprint("dopame", __name__)

_magic_note = "dopame_note"
_EXCERPT_LIMIT = 400


def fail(code, message, status):
    body = jsonify(code=code, message=message)
    body.status_code = status
    return body


def json_body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def require_login():
    if not getattr(current_user, "is_authenticated", False):
        return fail("unauthorized", "还没有登录。请先调用 login。", 401)
    return None


def note_connection():
    connection = sqlite3.connect(ub.app_DB_path, timeout=10)
    connection.execute(
        "CREATE TABLE IF NOT EXISTS dopame_note ("
        "book_id INTEGER PRIMARY KEY, body TEXT NOT NULL DEFAULT '', updated TEXT NOT NULL)"
    )
    return connection


def read_note(book_id):
    try:
        connection = note_connection()
        row = connection.execute("SELECT body FROM dopame_note WHERE book_id = ?", (int(book_id),)).fetchone()
        connection.close()
    except Exception:
        return ""
    return row[0] if row else ""


def write_note(book_id, body):
    connection = note_connection()
    connection.execute(
        "INSERT INTO dopame_note (book_id, body, updated) VALUES (?, ?, ?)"
        " ON CONFLICT(book_id) DO UPDATE SET body = excluded.body, updated = excluded.updated",
        (int(book_id), body, datetime.now(timezone.utc).isoformat()),
    )
    connection.commit()
    connection.close()


def epub_path(book):
    library = config.get_book_path()
    if not library or not book:
        return None
    for item in book.data:
        if (item.format or "").upper() == "EPUB":
            return os.path.normpath(os.path.join(library, book.path, item.name + ".epub"))
    return None


def html_to_text(raw):
    try:
        from lxml import html

        text = html.fromstring(raw).text_content()
    except Exception:
        text = re.sub(br"<[^>]+>", b" ", raw).decode("utf-8", "replace")
    return " ".join(text.split())


def excerpt_for(book, limit=_EXCERPT_LIMIT):
    path = epub_path(book)
    if not path or not os.path.isfile(path):
        return ""
    try:
        chunks = []
        with zipfile.ZipFile(path) as archive:
            names = [
                name
                for name in archive.namelist()
                if name.lower().endswith((".xhtml", ".html", ".htm")) and "nav" not in name.lower()
            ]
            for name in names:
                text = html_to_text(archive.read(name))
                if text:
                    chunks.append(text)
                if sum(len(part) for part in chunks) >= limit:
                    break
        return " ".join(chunks)[:limit]
    except Exception:
        return ""


def author_names(book):
    return [author.name.replace("|", ",") for author in book.authors]


def book_payload(book):
    return {"id": book.id, "title": book.title, "authors": author_names(book)}


def find_book(book_id=None, title=None):
    if book_id is not None:
        return calibre_db.get_book(int(book_id))
    if title:
        wanted = " ".join(str(title).split()).casefold()
        for book in calibre_db.session.query(db.Books).all():
            if " ".join(book.title.split()).casefold() == wanted:
                return book
    return None


def inject_context():
    return {
        "prepared_library": os.environ.get("CALIBRE_LIBRARY_DIR", ""),
        "dopame_excerpt": excerpt_for,
        "dopame_note": read_note,
    }


def inject_actions(response):
    content_type = response.headers.get("Content-Type", "")
    if "text/html" not in content_type:
        return response
    snippet = b'<script type="module" src="/dopame/actions.js"></script>'
    try:
        data = response.get_data()
    except Exception:
        return response
    if snippet in data or b"</body>" not in data:
        return response
    response.set_data(data.replace(b"</body>", snippet + b"</body>", 1))
    return response


@bp.route("/dopame/tools")
@login_required_if_no_ano
def tools():
    return render_title_template(
        "dopame/tools.html",
        title="书库工具",
        page="dopame",
        library=config.config_calibre_dir or "",
    )


@bp.route("/dopame/duplicates")
@login_required_if_no_ano
def duplicates():
    groups = {}
    if config.config_calibre_dir:
        for book in calibre_db.session.query(db.Books).all():
            key = " ".join((book.title or "").casefold().split())
            groups.setdefault(key, []).append(book)
    found = [books for books in groups.values() if len(books) > 1]
    return render_title_template(
        "dopame/duplicates.html",
        title="重复书名",
        page="dopame-duplicates",
        groups=found,
    )


@bp.route("/dopame/catalog.md")
@login_required_if_no_ano
def catalog():
    lines = ["# 书目", ""]
    if config.config_calibre_dir:
        by_author = {}
        for book in calibre_db.session.query(db.Books).order_by(db.Books.sort).all():
            names = author_names(book) or ["Unknown"]
            for name in names:
                by_author.setdefault(name, []).append(book.title)
        for name in sorted(by_author, key=str.casefold):
            lines.append("## " + name)
            lines.append("")
            for title in by_author[name]:
                lines.append("- " + title)
            lines.append("")
    if len(lines) == 2:
        lines.append("（书库是空的）")
        lines.append("")
    response = Response("\n".join(lines), mimetype="text/markdown; charset=utf-8")
    response.headers["Content-Disposition"] = 'attachment; filename="catalog.md"'
    return response


@bp.route("/dopame/notes/<int:book_id>", methods=["POST"])
@login_required_if_no_ano
def save_note(book_id):
    book = calibre_db.get_book(book_id)
    if not book:
        abort(404)
    write_note(book_id, request.form.get("body", ""))
    return redirect(url_for("web.show_book", book_id=book_id))


@bp.route("/dopame/api/login", methods=["POST"])
def api_login():
    data = json_body()
    username = strip_whitespaces(str(data.get("username", ""))).lower()
    password = data.get("password", "")
    if not username or not isinstance(password, str):
        return fail("bad_args", "username 和 password 都必须提供", 400)
    user = ub.session.query(ub.User).filter(ub.User.name.ilike(username)).first()
    if not user or user.name == "Guest" or not check_password_hash(str(user.password), password):
        return fail("unauthorized", "用户名或密码不对", 401)
    login_user(user, remember=True)
    config.config_is_initial = False
    return jsonify(username=user.name)


@bp.route("/dopame/api/library", methods=["POST"])
def api_library():
    denied = require_login()
    if denied:
        return denied
    if not current_user.role_admin():
        return fail("forbidden", "只有管理员可以设置书库", 403)
    data = json_body()
    library = strip_whitespaces(str(data.get("path") or os.environ.get("CALIBRE_LIBRARY_DIR", "")))
    metadata = os.path.join(library, "metadata.db") if library else ""
    if not library or not os.path.isfile(metadata) or not os.access(metadata, os.W_OK):
        return fail("invalid_library", "这个目录里没有可写的 metadata.db", 400)
    try:
        calibre_db.setup_db(library, ub.app_DB_path)
        config.config_calibre_dir = library
        config.save()
        calibre_db.update_config(config, library, ub.app_DB_path)
        config.store_calibre_uuid(calibre_db, db.Library_Id)
    except Exception as error:
        log.exception("set library failed")
        return fail("failed", str(error), 500)
    return jsonify(path=library, configured=True)


@bp.route("/dopame/api/upload", methods=["POST"])
def api_upload():
    denied = require_login()
    if denied:
        return denied
    if not current_user.role_upload():
        return fail("forbidden", "这个用户不能上传", 403)
    if not config.config_calibre_dir:
        return fail("no_library", "还没有设置书库", 409)
    data = json_body()
    filename = str(data.get("filename") or "book.epub")
    encoded = data.get("content_base64")
    if not isinstance(encoded, str) or not encoded:
        return fail("bad_args", "content_base64 必须是 EPUB 的 base64", 400)
    try:
        raw = base64.b64decode(encoded, validate=True)
    except Exception:
        return fail("bad_args", "content_base64 不是合法的 base64", 400)
    if len(raw) > 15_000_000:
        return fail("too_large", "EPUB 超过 15 MB", 413)
    if not filename.lower().endswith(".epub"):
        filename += ".epub"
    storage = FileStorage(stream=BytesIO(raw), filename=os.path.basename(filename))
    try:
        calibre_db.create_functions(config)
        meta, error = file_handling_on_upload(storage)
        if error:
            message = "上传被拒绝"
            return fail("rejected", message, 400)
        db_book, input_authors, title_dir = create_book_on_upload(False, meta)
        edit_book_comments(Markup(meta.description or "").unescape(), db_book)
        moved = helper.update_dir_structure(
            db_book.id,
            config.get_book_path(),
            input_authors[0],
            meta.file_path,
            title_dir + meta.extension.lower(),
        )
        move_coverfile(meta, db_book)
        if moved:
            calibre_db.session.rollback()
            return fail("failed", str(moved), 500)
        calibre_db.set_metadata_dirty(db_book.id)
        calibre_db.session.commit()
        book = calibre_db.get_book(db_book.id)
    except Exception as error:
        calibre_db.session.rollback()
        log.exception("upload failed")
        return fail("failed", str(error), 500)
    return jsonify(book_payload(book))


@bp.route("/dopame/api/metadata", methods=["POST"])
def api_metadata():
    denied = require_login()
    if denied:
        return denied
    if not (current_user.role_edit() or current_user.role_admin()):
        return fail("forbidden", "这个用户不能改元数据", 403)
    data = json_body()
    book = find_book(data.get("id"), None if data.get("id") is not None else data.get("title"))
    if not book:
        return fail("not_found", "没有找到这本书", 404)
    new_title = data.get("new_title")
    authors = data.get("authors")
    if not isinstance(new_title, str) and not isinstance(authors, str):
        return fail("bad_args", "需要 new_title 或 authors", 400)
    try:
        calibre_db.create_functions(config)
        title_change = False
        if isinstance(new_title, str):
            title_change = handle_title_on_edit(book, new_title)
        if isinstance(authors, str):
            input_authors, author_change = handle_author_on_edit(book, authors)
        else:
            input_authors = [author.name for author in book.authors] or ["Unknown"]
            author_change = False
        if title_change or author_change:
            moved = helper.update_dir_structure(book.id, config.get_book_path(), input_authors[0])
            if moved:
                calibre_db.session.rollback()
                return fail("failed", str(moved), 500)
        book.last_modified = datetime.now(timezone.utc)
        calibre_db.set_metadata_dirty(book.id)
        calibre_db.session.commit()
        book = calibre_db.get_book(book.id)
    except Exception as error:
        calibre_db.session.rollback()
        log.exception("edit metadata failed")
        return fail("failed", str(error), 500)
    return jsonify(book_payload(book))


@bp.route("/dopame/api/books", methods=["GET"])
def api_books():
    denied = require_login()
    if denied:
        return denied
    author = request.args.get("author", "")
    wanted = " ".join(author.replace("|", ",").split()).casefold()
    books = []
    if config.config_calibre_dir and wanted:
        for book in calibre_db.session.query(db.Books).all():
            names = [" ".join(name.replace("|", ",").split()).casefold() for name in author_names(book)]
            if wanted in names:
                books.append(book_payload(book))
    return jsonify(author=author, books=books)


@bp.route("/dopame/api/read/<int:book_id>", methods=["GET"])
def api_read(book_id):
    denied = require_login()
    if denied:
        return denied
    book = calibre_db.get_filtered_book(book_id)
    path = epub_path(book) if book else None
    if not book or not path or not os.path.isfile(path):
        return fail("not_found", "这本书没有可读的 EPUB", 404)
    return jsonify(
        id=book.id,
        title=book.title,
        format="EPUB",
        reader=url_for("web.read_book", book_id=book.id, book_format="epub"),
        excerpt=excerpt_for(book),
    )


API_VIEWS = (api_login, api_library, api_upload, api_metadata, api_books, api_read)
