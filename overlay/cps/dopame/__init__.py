# SPDX-License-Identifier: GPL-3.0-or-later
# Dopame OS additions for Calibre-Web. The upstream app stays GPL-3.0-or-later.

def register(app):
    from cps import csrf

    from .views import API_VIEWS, bp, inject_actions, inject_context

    app.register_blueprint(bp)
    app.context_processor(inject_context)
    app.after_request(inject_actions)
    if csrf:
        for view in API_VIEWS:
            csrf.exempt(view)
