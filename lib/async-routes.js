// Express 4 ignores rejected promises from async handlers, which leaves the
// request hanging until it times out. Forward them to the error handler.
const Layer = require('express/lib/router/layer');

Layer.prototype.handle_request = function handle(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return next(); // error handler, not a request handler
    try {
        const out = fn(req, res, next);
        if (out && typeof out.catch === 'function') out.catch(next);
    } catch (err) { next(err); }
};
