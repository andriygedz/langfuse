// Messages can quote names and text from the template.
const MAX_MESSAGE_LENGTH = 300;

export class JinjaTemplateError extends Error {
  override name = "JinjaTemplateError";
}

export function fail(message: string): never {
  throw new JinjaTemplateError(message.slice(0, MAX_MESSAGE_LENGTH));
}
