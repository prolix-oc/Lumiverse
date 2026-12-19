/** Messages and reasons here can be logged without including URLs, credentials, or payload data. */
export class TokenizerLoadError extends Error {
  constructor(
    readonly stage: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "TokenizerLoadError";
  }
}
