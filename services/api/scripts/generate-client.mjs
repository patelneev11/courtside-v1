import { readFileSync, writeFileSync } from "node:fs";

const spec = JSON.parse(readFileSync(new URL("../openapi/openapi.json", import.meta.url), "utf8"));
const output = new URL("../src/client/generated.ts", import.meta.url);

function typeOf(schema) {
  if (schema.$ref) {
    const key = schema.$ref.split("/").at(-1);
    if (!Object.hasOwn(spec.components.schemas, key)) throw new Error(`Unknown schema: ${key}`);
    return key;
  }
  if ("const" in schema) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (Array.isArray(schema.type)) return schema.type.map((type) => typeOf({ ...schema, type })).join(" | ");
  if (schema.type === "array") return `Array<${typeOf(schema.items)}>`;
  if (schema.type === "object") {
    if (!schema.properties) return `Record<string, ${schema.additionalProperties === false ? "never" : "unknown"}>`;
    return `{ ${Object.entries(schema.properties).map(([key, value]) =>
      `${JSON.stringify(key)}${schema.required?.includes(key) ? "" : "?"}: ${typeOf(value)}`).join("; ")} }`;
  }
  if (["boolean", "number", "string", "null"].includes(schema.type)) return schema.type;
  if (schema.type === "integer") return "number";
  throw new Error(`Unsupported schema: ${JSON.stringify(schema)}`);
}

const types = Object.entries(spec.components.schemas)
  .map(([name, schema]) => `export type ${name} = ${typeOf(schema)};`);
const methods = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => {
    const body = operation.requestBody?.content["application/json"]?.schema;
    const response = Object.entries(operation.responses).find(([status]) => status.startsWith("2"))?.[1];
    if (!response) throw new Error(`Missing success response for ${operation.operationId}`);
    const schema = response.content?.["application/json"]?.schema;
    const parameters = [body && `body: ${typeOf(body)}`, operation.security && "options?: SessionOptions"].filter(Boolean);
    return `    ${operation.operationId}: (${parameters.join(", ")}) => request<${schema ? typeOf(schema) : "void"}>(${JSON.stringify(path)}, ${JSON.stringify(method.toUpperCase())}${body ? ", body" : operation.security ? ", undefined" : ""}${operation.security ? ", options" : ""}),`;
  }),
);

writeFileSync(output, `// Generated from openapi/openapi.json. Do not edit.
${types.join("\n")}

export type SessionOptions = { token?: string };

export class ApiClientError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function createClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  async function request<T>(path: string, method: string, body?: unknown, options?: SessionOptions): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options?.token) headers.set("Authorization", "Bearer " + options.token);
    const response = await fetcher(baseUrl.replace(/\\/$/, "") + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => null)) as ErrorResponse | null;
      throw new ApiClientError(response.status, error?.error?.code ?? "HTTP_ERROR",
        error?.error?.message ?? response.statusText);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
${methods.join("\n")}
  };
}
`);
