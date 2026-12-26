import { readFileSync, writeFileSync } from "node:fs";
import { load } from "js-yaml";

const input = process.argv[2] ?? new URL("../../../docs/api/openapi.yaml", import.meta.url);
const spec = load(readFileSync(input, "utf8"));
const output = new URL("../src/client/generated.ts", import.meta.url);

const operations = [
  ["/health", "get"], ["/auth/signup", "post"], ["/auth/csrf", "get"], ["/auth/login", "post"],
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
  if (schema.allOf) return schema.allOf.map((part) => `(${typeOf(part)})`).join(" & ");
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

function headerParameter(parameter) {
  if (parameter.$ref) {
    const key = parameter.$ref.split("/").at(-1);
    parameter = spec.components.parameters?.[key];
    if (!parameter) throw new Error(`Unknown parameter: ${key}`);
  }
  if (parameter.in !== "header") throw new Error(`Unsupported parameter: ${parameter.in} ${parameter.name}`);
  const words = parameter.name.replace(/^X-/i, "").toLowerCase().split("-");
  const key = words[0] + words.slice(1).map((word) => word[0].toUpperCase() + word.slice(1)).join("");
  return { ...parameter, key };
}

const methods = operations.map(([path, method]) => {
    const operation = spec.paths[path][method];
    const body = operation.requestBody?.content["application/json"]?.schema;
    const response = Object.entries(operation.responses).find(([status]) => status.startsWith("2"))?.[1];
    if (!response) throw new Error(`Missing success response for ${operation.operationId}`);
    const schema = response.content?.["application/json"]?.schema;
    const authenticated = (operation.security ?? spec.security ?? []).length > 0;
    const headers = (operation.parameters ?? []).map(headerParameter);
    const headersRequired = headers.some((header) => header.required);
    const headerOptions = headers.length && `{ ${headers.map(({ key, required, schema }) =>
      `${key}${required ? "" : "?"}: ${typeOf(schema)}`).join("; ")} }`;
    const optionsType = [authenticated && "SessionOptions", headerOptions].filter(Boolean).join(" & ");
    const parameters = [body && `body: ${typeOf(body)}`,
      optionsType && `options${headersRequired ? "" : "?"}: ${optionsType}`].filter(Boolean);
    const args = [JSON.stringify(path), JSON.stringify(method.toUpperCase())];
    if (body || optionsType) args.push(body ? "body" : "undefined");
    if (authenticated || headers.length) args.push(authenticated ? "options" : "undefined");
    if (headers.length) args.push(`{ ${headers.map(({ name, key }) =>
      `${JSON.stringify(name)}: options${headersRequired ? "." : "?."}${key}`).join(", ")} }`);
    return `    ${operation.operationId}: (${parameters.join(", ")}) => request<${schema ? typeOf(schema) : "void"}>(${args.join(", ")}),`;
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
  async function request<T>(
    path: string, method: string, body?: unknown, options?: SessionOptions, operationHeaders?: Record<string, unknown>,
  ): Promise<T> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options?.token) headers.set("Authorization", "Bearer " + options.token);
    for (const [name, value] of Object.entries(operationHeaders ?? {})) {
      if (value !== undefined) headers.set(name, String(value));
    }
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
