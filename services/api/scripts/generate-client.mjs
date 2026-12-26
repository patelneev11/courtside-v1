import { readFileSync, writeFileSync } from "node:fs";
import { load } from "js-yaml";

const input = process.argv[2] ?? new URL("../../../docs/api/openapi.yaml", import.meta.url);
const spec = load(readFileSync(input, "utf8"));
const output = new URL("../src/client/generated.ts", import.meta.url);

const { SignupInput } = spec.components.schemas;
SignupInput.properties.dateOfBirth ??= { type: "string", format: "date" };
if (!SignupInput.required.includes("dateOfBirth")) SignupInput.required.push("dateOfBirth");

const operations = [
  ["/health", "get"], ["/auth/signup", "post"], ["/auth/login", "post"],
  ["/auth/logout", "post"], ["/auth/session", "get"], ["/me", "get"],
];
const referenced = new Set();

function typeOf(schema) {
  if (schema.$ref) {
    const key = schema.$ref.split("/").at(-1);
    if (!Object.hasOwn(spec.components.schemas, key)) throw new Error(`Unknown schema: ${key}`);
    referenced.add(key);
    return key;
  }
  if (schema.oneOf) return schema.oneOf.map(typeOf).join(" | ");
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

const methods = operations.map(([path, method]) => {
    const operation = spec.paths[path][method];
    const body = operation.requestBody?.content["application/json"]?.schema;
    const response = Object.entries(operation.responses).find(([status]) => status.startsWith("2"))?.[1];
    if (!response) throw new Error(`Missing success response for ${operation.operationId}`);
    const schema = response.content?.["application/json"]?.schema;
    const authenticated = (operation.security ?? spec.security ?? []).length > 0;
    const parameters = [body && `body: ${typeOf(body)}`, authenticated && "options?: SessionOptions"].filter(Boolean);
    return `    ${operation.operationId}: (${parameters.join(", ")}) => request<${schema ? typeOf(schema) : "void"}>(${JSON.stringify(path)}, ${JSON.stringify(method.toUpperCase())}${body ? ", body" : authenticated ? ", undefined" : ""}${authenticated ? ", options" : ""}),`;
});
referenced.add("ErrorResponse");
const types = [];
for (const name of referenced) types.push(`export type ${name} = ${typeOf(spec.components.schemas[name])};`);

writeFileSync(output, `// Generated from docs/api/openapi.yaml. Do not edit.
${types.join("\n")}

export type SessionOptions = { token?: string };

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: ErrorResponse["error"]["details"],
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export function createClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  async function request<T>(path: string, method: string, body?: unknown, options?: SessionOptions): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options?.token) headers.set("Authorization", "Bearer " + options.token);
    const bearer = options?.token || (body && typeof body === "object" && "transport" in body && body.transport === "bearer");
    const response = await fetcher(baseUrl.replace(/\\/$/, "") + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: bearer ? "omit" : "same-origin",
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => null)) as ErrorResponse | null;
      throw new ApiClientError(response.status, error?.error?.code ?? "HTTP_ERROR",
        error?.error?.message ?? response.statusText, error?.error?.details, error?.error?.requestId);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
${methods.join("\n")}
  };
}
`);
