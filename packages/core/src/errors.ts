/** Typed application errors, mapped to HTTP status codes in one place. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly code:
      | "not_found"
      | "unauthorized"
      | "forbidden"
      | "invalid"
      | "too_large"
      | "provider",
    readonly status: number,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Not found") {
    super(message, "not_found", 404);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized") {
    super(message, "unauthorized", 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Forbidden") {
    super(message, "forbidden", 403);
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super(message, "invalid", 400);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = "Payload too large") {
    super(message, "too_large", 413);
  }
}

export class ProviderError extends AppError {
  constructor(message: string) {
    super(message, "provider", 502);
  }
}
