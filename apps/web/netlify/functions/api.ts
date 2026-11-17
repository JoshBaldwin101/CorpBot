import { handleApi } from "../../src/bff/handler.js";

export default function handler(request: Request): Promise<Response> {
  return handleApi(request);
}
