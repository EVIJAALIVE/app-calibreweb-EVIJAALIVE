# Calibre-Web for Dopame OS

## 原项目

- 地址：https://github.com/janeczku/calibre-web
- 版本：标签 `0.6.27`，提交 `c3756a903e7d91b2ab7e12c1b5ff818a61cc1e16`
- 许可证：GPL-3.0-or-later（仓库根目录的 `LICENSE`，上游版权归 Calibre-Web 的原作者）
- 本仓库的改动同样按 GPL-3.0-or-later 公开。上游源码在 `upstream/` 子模块里，版权声明留在原文件头

## 安装

在 Dopame OS 里安装这个应用并打开。不需要再装 Python、Calibre、数据库或别的服务。打开以后用默认管理员登录即可。

本机检查打包：`bun install`，然后 `acdev check` 和 `acdev build`。`bun install` 会运行 `scripts/prepare.mjs`，拉 CPython、复制并修补 Calibre-Web、安装 Python 依赖。

## 改了什么

原项目以 git 子模块放在 `upstream/`，固定在上面的提交。构建时 `scripts/prepare.mjs` 把它复制到 `build/calibre-web/`，再打 `patches/`、盖上 `overlay/`。不直接改子模块里的历史。

- `patches/0001-disable-updater.patch`：环境变量 `CALIBRE_DISABLE_UPDATER=1` 时关掉应用内更新。安装目录在打包后不可写，自更新会写坏或报错。
- `patches/0002-enable-uploads.patch`：新库的「允许上传」默认打开。上游默认是关的，核心清单里的上传否则还要再进一层设置。管理员仍可在 Basic Configuration 里关掉。
- `patches/0003-listen-port.patch`：套接字路径太长时，用 `CALIBRE_LISTEN_PORT` 改听 `127.0.0.1` 的临时端口。上游没有命令行端口参数，端口写在 `app.db` 里。
- `patches/0004-dopame-before-request.patch`：书库还没配好时，`/dopame/` 接口不被重定向到数据库配置页。
- `patches/0005-bind-library.patch`：第一次启动、书库路径还是空的时候，绑定 `CALIBRE_LIBRARY_DIR`。
- `patches/0006-register-dopame.patch`：挂上 Dopame 的页面和 JSON 接口。
- `patches/0007-epub-mime-fallback.patch`：没有 libmagic 时，EPUB 按 zip 容器里的 `mimetype` 判断，不拒绝上传。
- `patches/0008-wand-*.patch`：没有 ImageMagick 时，Wand 导入失败只记日志，进程照常起来。封面生成会退回默认封面。
- `patches/0009-author-page.patch`：作者页在没有 Goodreads 资料时不再因为 `author.name` 崩掉。按作者筛选依赖这一页。
- `patches/0010-author-label.patch`：编辑页作者输入框的 label 指向 `authors`，总管能对上这个框。
- `patches/0011-layout.patch`：上传框加上 `aria-label="Upload an ebook"`，导航加上「书库工具」。
- `patches/0012-detail.patch`：在线阅读在当前窗口打开；书页上显示开头摘录和阅读笔记。
- `patches/0013-library-hint.patch`：数据库配置页写出已经准备好的书库路径，空着的时候预填这一路径。
- `overlay/cps/dopame/`：登录、设置书库、上传、改元数据、按作者列出、确认能读的 JSON 接口；Markdown 书目、重复书名、阅读笔记。
- `src/server.js`：JS 后端。用随包的 CPython 拉起 Calibre-Web，把窗口的 HTTP 转给它。第一次启动时，如果数据目录里还没有 `library/metadata.db`，就复制上游自带的空库（`library/metadata.db`，没有书）。
- `src/dopame-actions.js`：在每个 HTML 页面里用 `acde:actions` 登记总管可调用的功能。
- `acde.config.jsonc`：应用 id 是 `calibre-web`，入口是 `/`。`backend.files` 带上 `runtime/python`、`build/calibre-web` 和 `src/dopame-actions.js`。

没有改 Calibre 的书目表结构。`metadata.db` 还是 Calibre 的库，只是放在应用数据目录。Calibre-Web 自己的用户和设置在同一数据目录的 `app.db`。

## 服务

随包带的：

- CPython 3.13.18（Astral `python-build-standalone` `20261201` 的 `x86_64-unknown-linux-gnu` `install_only_stripped`）。校验和写在 `scripts/prepare.mjs`。`acdev check` 会提示后端大约 261 MB，这是解释器和依赖的体积。
- Calibre-Web `0.6.27` 的 `requirements.txt` 里那些包（Flask、SQLAlchemy、Tornado、lxml、PyPDF、cryptography 等），见 `python/requirements.txt`。不装 optional-requirements.txt 里的 Google Drive、LDAP、OAuth、Goodreads、Kobo 依赖。
- Tornado，由 Calibre-Web 自己拉起。优先听应用私有套接字目录里的 `cw.sock`。JS 后端听运行时交给它的端口（配置里是 3000，运行时改写成 `$ACDE_APP_SOCKETS/3000.sock`）。页面只访问这个 JS 后端，再由它用 HTTP 转给 Tornado。套接字完整路径超过 100 字节时，Tornado 改为只绑 `127.0.0.1` 的空闲端口。
- 空的 Calibre `metadata.db`：第一次启动复制到 `$ACDE_APP_DATA/library/metadata.db`。这是上游仓库里的空库，没有书。
- Calibre-Web 的 `app.db`、密钥、缓存、临时文件和日志：`$ACDE_APP_DATA/app.db`、`$ACDE_APP_DATA/.key`、`$ACDE_APP_DATA/cache`、`$ACDE_APP_DATA/tmp`、`$ACDE_APP_DATA/calibre-web.log`。

现场安装的：无。验收环境不需要另装数据库或其他服务。

联网：核心清单不需要外网。从网上抓元数据、Goodreads、自更新都没有启用。格式转换要 Calibre 的 `ebook-convert`，没有随包，不能用。

## 核心功能怎么验

默认管理员是上游的 `admin` / `admin123`。登录页的语言跟浏览器走：英文是 Username、Password、Login；简体中文是用户名、密码、登录。登录之后这个管理员的界面语言是英语。

1. 登录并设置书库：打开应用，用 `admin` / `admin123` 登录。应进入书库（标题是 Books），这时还没有书。点右上角 Admin，再点 Edit Calibre Database Configuration（地址是 `/admin/dbconfig`）。Location of Calibre Database 里应已是应用数据目录下的 `library`，页面上「空书库已放在应用数据目录」写出同一路径。点 Save。页面应出现 Database Settings updated。关掉应用再打开，用同一账号登录，这个路径还在。
2. 上传 EPUB：登录后右上角有 Upload，文件框的可访问名字是 “Upload an ebook”。选一本 `.epub`，上传完成后应进入这本书的编辑页，书库里能看到它。
3. 在网页里阅读：打开这本书，点 Read in Browser（按钮 id 是 `readbtn`）。阅读器在当前窗口打开，标题栏是这本书的名字，正文是 EPUB 里的章节。阅读器里的 Books 链回书库。
4. 改元数据并按作者筛选：在编辑页改 Book Title 和 Author（作者框 id 是 `authors`），点 Save。回到书页应看到新书名和新作者。点左侧 Authors，再点这个作者名字，列表里应有这本书，其他作者的书不应混在这一页。

`bun scripts/verify-core.mjs` 用随包的 CPython 走了上面四条，并在停掉进程再启动后核对书名、作者和笔记还在。没有在官方验收用的 Dopame OS 上装过这个包。

## 新功能

- 开头摘录：书页上 `id="dopame-excerpt"` 是 EPUB 正文开头的一段文字。验证：上传后打开书页，应看到章节里的句子。
- 阅读笔记：同一页的「阅读笔记」文本框，点「保存笔记」。笔记写在 `app.db` 的 `dopame_note` 表。验证：写一句，保存后书页上还在；完全退出再打开，这句话还在。
- Markdown 书目：导航「书库工具」（`/dopame/tools`）里的「下载 Markdown 书目」（`/dopame/catalog.md`）。按作者分组。验证：下载的文件里有 `##` 加作者名，以及对应书名。
- 重复书名：书库工具里的「重复书名」（`/dopame/duplicates`）。书名忽略大小写和多余空格后相同的书列在一起。验证：两本同名书都在时，页面有 `id="duplicate-groups"` 和这个书名；只有一本时显示「没有书名相同的书。」

## 总管

总管能操作：

- 登录页的用户名、密码有 label，提交按钮是 Login（或浏览器语言下的「登录」）。
- 数据库配置页的路径框 label 是 Location of Calibre Database，保存按钮是 Save。
- 上传文件框有 `aria-label="Upload an ebook"`，旁边的字是 Upload。
- 编辑页 Book Title 的 label 指向 `title`，Author 的 label 指向 `authors`，保存按钮是 Save。
- Read in Browser 是链接，文字里有 Read in Browser。作者名字是链接，点开会进该作者的书。
- 这些控件是原生 `input`、`button`、`a` 或带 label 的控件。

总管能调用（`acde.config.jsonc` 的 `actions`，页面脚本 `src/dopame-actions.js`）：

- `login`：用用户名和密码登录
- `set_library`：把书库设到含 `metadata.db` 的目录；不传 path 时用已经放好的空书库
- `upload_epub`：上传一本 EPUB（`content_base64`，约 15 MB 以内）
- `edit_metadata`：按 id 改 `new_title` 或 `authors`
- `filter_by_author`：按作者名列出书
- `read_book`：确认 EPUB 文件在，并返回阅读器地址和开头文字

前六项盖住四条核心功能。`login` 之后才能调用后面几项。

## 已知问题

- 默认密码是上游的 `admin123`。登录后可以在账号页改掉。验收要的是这个默认管理员，所以没有换成别的初始密码。
- 登录表单沿用上游的限制：同一用户名一分钟内失败 3 次会暂时拒绝。用对密码不受影响。
- 不能转换格式，也不能用 Calibre 桌面程序的 `ebook-convert`。
- 没有随包 ImageMagick。没有封面的 EPUB 用默认封面；从 PDF 抽封面不可用。阅读 EPUB 不依赖封面。
- 没有随包 libmagic。上传内容检查对 EPUB 看 zip 容器，其他格式在没有 libmagic 时会被拒绝。
- Google Drive、LDAP、OAuth、Goodreads、Kobo 同步、从网上抓元数据都没有装依赖，不能用。
- 应用内检查更新已关掉。
- 登录失败或书库路径不对时，页面上的红色提示是上游原有的错误，不是未处理异常。
- `acdev check` 关于后端体积的警告是解释器和依赖，不是多打进去的无关程序。

## AI 工具

- Cursor 云端代理（模型 Grok 4.7）。实现、打包脚本和本说明都由该代理编写。没有使用其他 AI 工具。
