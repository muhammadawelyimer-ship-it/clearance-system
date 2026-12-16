class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
// Lets async route functions throw errors that reach the error handler.
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { HttpError, asyncHandler };
