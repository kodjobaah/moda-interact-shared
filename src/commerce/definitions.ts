import { z } from "zod";
import { CommercePurposeOutputSchemaSchema } from "./purpose-output";
import { gt } from "semver";
import {
  boundedJson,
  ContractVersionSchema,
  IdSchema,
  SemverSchema,
  HashSchema,
  distinct,
} from "./primitives";
import {
  InputSchemaSchema,
  DetailsSchemaSchema,
  safeName,
  safePath,
  type SubsetSchema,
  compileSubset,
} from "./subset";
import { canonicalJson } from "./canonical-json";
import {
  definitionFitsStorage,
  DEFINITION_SIZE_MESSAGE,
} from "./definition-size";
import {
  ExternalPathSchema,
  ExternalQueryMappingsSchema,
  ExternalQueryValueSchema,
  ExternalResponseFormatSchema,
  ResponseProcessingSchema,
} from "./external";
export const ToolNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,127}$/)
  .refine((n) => n !== "finalResponse");
export const CommerceExecutionPurposeSchema = z.literal(
  "INITIAL_RECOVERY_OUTREACH",
);
export const CommercePurposeProfileSchema = z
  .strictObject({
    purpose: CommerceExecutionPurposeSchema,
    featureId: IdSchema,
    releaseId: IdSchema,
    behaviourPrompt: z
      .string()
      .refine((value) => new TextEncoder().encode(value).length <= 32768),
    capabilities: z
      .array(
        z.strictObject({
          capabilityId: IdSchema,
          toolId: IdSchema,
          revisionId: IdSchema,
          name: ToolNameSchema,
          position: z.number().int().nonnegative(),
          inputSchema: InputSchemaSchema,
          outputSchema: CommercePurposeOutputSchemaSchema,
        }),
      )
      .min(1, { message: "PROFILE_EMPTY" })
      .max(32),
  })
  .superRefine((profile, ctx) => {
    const members = profile.capabilities;
    if (
      !distinct(members.map((member) => member.name)) ||
      !distinct(members.map((member) => member.capabilityId)) ||
      members.some(
        (member, index) =>
          index > 0 && member.position <= members[index - 1].position,
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Invalid purpose profile membership/order",
      });
  })
  .transform((profile) => {
    const snapshot = structuredClone(profile);
    const freeze = (value: unknown): void => {
      if (value && typeof value === "object") {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
      }
    };
    freeze(snapshot);
    return snapshot;
  });
/** New outreach callers must resolve a present validated snapshot; legacy conversation parsing remains optional. */
export function requireCommercePurposeProfile(raw: unknown) {
  return CommercePurposeProfileSchema.parse(raw);
}
export type CommerceExecutionPurpose = z.infer<
  typeof CommerceExecutionPurposeSchema
>;
export type CommercePurposeProfile = z.infer<
  typeof CommercePurposeProfileSchema
>;

export const PublishedGrantedToolSchema = z.strictObject({
  toolId: IdSchema,
  toolRevisionId: IdSchema,
  toolName: ToolNameSchema,
  definitionVersion: SemverSchema,
  capabilityKeys: z
    .array(IdSchema)
    .min(1)
    .max(32)
    .refine((v) => distinct(v) && v.join("\0") === [...v].sort().join("\0")),
});
export const PublishedToolDescriptorSchema = z.strictObject({
  toolId: IdSchema,
  toolRevisionId: IdSchema,
  name: ToolNameSchema,
  definitionVersion: SemverSchema,
  description: z.string().min(1).max(4096),
  inputSchema: InputSchemaSchema,
});
export const CommerceBuiltInToolNameSchema = z
  .enum(["commerce_get_discount_options", "commerce_get_discount_details"])
  .meta({ maxLength: 29 });
export const CommerceBuiltInToolGrantSchema = z.strictObject({
  kind: z.enum(["BUILT_IN"]).meta({ maxLength: 8 }),
  toolName: CommerceBuiltInToolNameSchema,
  definitionVersion: z.enum(["2.0.0"]).meta({ maxLength: 5 }),
});
export const CommerceBuiltInToolDescriptorSchema = z.strictObject({
  kind: z.enum(["BUILT_IN"]).meta({ maxLength: 8 }),
  name: CommerceBuiltInToolNameSchema,
  definitionVersion: z.enum(["2.0.0"]).meta({ maxLength: 5 }),
  description: z.string().min(1).max(4096),
  inputSchema: InputSchemaSchema,
});
export type PublishedGrantedTool = z.infer<typeof PublishedGrantedToolSchema>;
export type PublishedToolDescriptor = z.infer<
  typeof PublishedToolDescriptorSchema
>;
export type CommerceBuiltInToolGrant = z.infer<
  typeof CommerceBuiltInToolGrantSchema
>;
export type CommerceBuiltInToolDescriptor = z.infer<
  typeof CommerceBuiltInToolDescriptorSchema
>;
export const GrantedToolSchema = z.union([
  PublishedGrantedToolSchema,
  CommerceBuiltInToolGrantSchema,
]);
export const ToolDescriptorSchema = z.union([
  PublishedToolDescriptorSchema,
  CommerceBuiltInToolDescriptorSchema,
]);
export const GrantedToolsSchema = z
  .array(GrantedToolSchema)
  .max(32)
  .refine((values) => {
    const published = values.filter(
      (value): value is PublishedGrantedTool => !("kind" in value),
    );
    return (
      distinct(values.map((value) => value.toolName)) &&
      distinct(published.map((value) => value.toolId))
    );
  });
export const isBuiltInTool = <T extends GrantedTool | ToolDescriptor>(
  value: T,
): value is Extract<T, { kind: "BUILT_IN" }> =>
  "kind" in value && value.kind === "BUILT_IN";

const MappingSchema = z.union([
  z.strictObject({
    input: z.string().refine(safeName),
    omitIfMissing: z.literal(true).optional(),
  }),
  z.strictObject({ literal: boundedJson(8192) }),
]);
const MappingsSchema = z
  .record(z.string().refine(safeName), MappingSchema)
  .refine((v) => Object.keys(v).length <= 32);
export const POLICY_OPERATIONS = [
  "taxonomy.resolveCategories",
  "products.search",
  "products.get",
  "shipping.getInformation",
  "recovery.getBasket",
  "shopify.searchProducts",
  "discounts.getOptions",
  "discounts.getDetails",
  "discounts.evaluate",
  "products.findQualifying",
  "products.findSimilar",
] as const;
export const ExternalHttpExecutionSchema = z
  .strictObject({
    kind: z.literal("EXTERNAL_HTTP"),
    executorVersion: z.literal("1.0.0"),
    connectionRevisionId: IdSchema,
    method: z.literal("GET"),
    path: ExternalPathSchema,
    query: ExternalQueryMappingsSchema,
    responseFormat: ExternalResponseFormatSchema,
    resultPath: z.string().refine((value) => value === "" || safePath(value)),
    responseProcessing: ResponseProcessingSchema,
    resultSchema: DetailsSchemaSchema,
  })
  .superRefine((value, ctx) => {
    if (
      value.responseProcessing.kind === "JAVASCRIPT" &&
      value.resultPath !== ""
    )
      ctx.addIssue({
        code: "custom",
        path: ["resultPath"],
        message: "JAVASCRIPT processing requires an empty resultPath",
      });
    if (
      value.responseProcessing.kind !== "JAVASCRIPT" &&
      value.responseFormat.mode !== "JSON"
    )
      ctx.addIssue({
        code: "custom",
        path: ["responseFormat", "mode"],
        message: "Visual processing requires JSON",
      });
  });
export const CommerceExecutionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("SHOPIFY_STOREFRONT_QUERY"),
    executorVersion: z.literal("1.0.0"),
    apiVersion: z.literal("2026-07"),
    schemaHash: HashSchema,
    document: z
      .string()
      .min(1)
      .refine((v) => new TextEncoder().encode(v).length <= 16384),
    operationName: z.string().refine(safeName),
    variables: MappingsSchema,
    resultPath: z.string().refine(safePath),
  }),
  z.strictObject({
    kind: z.literal("POLICY_OPERATION"),
    operation: z.enum(POLICY_OPERATIONS),
    operationVersion: z.literal("1.0.0"),
    arguments: MappingsSchema,
  }),
  ExternalHttpExecutionSchema,
]);
export type ExternalHttpExecution = Extract<
  z.infer<typeof CommerceExecutionSchema>,
  { kind: "EXTERNAL_HTTP" }
>;
function tokensValid(text: string, root: "result" | "item") {
  if (/[<>]/.test(text)) return false;
  const residue = text.replace(/\{\{([^{}]+)\}\}/g, (_all, path: string) =>
    path.startsWith(root + ".") && safePath(path.slice(root.length + 1))
      ? ""
      : "{{invalid}}",
  );
  return !residue.includes("{{") && !residue.includes("}}");
}
const fixed = z
  .string()
  .max(4096)
  .refine((v) => !/[<>]|\{\{|\}\}/.test(v));
export const ResponseTemplateSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("text"),
    text: z
      .string()
      .max(4096)
      .refine((v) => tokensValid(v, "result")),
    unavailable: fixed,
  }),
  z.strictObject({
    kind: z.literal("items"),
    itemsPath: z.string().refine(safePath),
    item: z
      .string()
      .max(4096)
      .refine((v) => tokensValid(v, "item")),
    empty: fixed,
    unavailable: fixed,
  }),
]);
const identity = {
  name: ToolNameSchema,
  definitionVersion: SemverSchema,
  description: z.string().min(1).max(4096),
};
const forbiddenInput =
  /^(shopid|customerid|checkoutrecoveryid|conversationid|grantid|releaseid|token|accesstoken|domain|headers|url|graphql|document|authorization)$/i;
const forbiddenExternalInput =
  /^(authorization|cookie|set-cookie|host|x-api-key|api_key|apikey|access_token|token|secret|password)$/i;
export const CommerceToolDefinitionSchema = z
  .strictObject({
    ...identity,
    inputSchema: InputSchemaSchema,
    execution: CommerceExecutionSchema,
    responseTemplate: ResponseTemplateSchema,
  })
  .refine(definitionFitsStorage, { message: DEFINITION_SIZE_MESSAGE })
  .superRefine((d, ctx) => {
    const properties = d.inputSchema.properties!;
    const containsAuthority = (schema: SubsetSchema): boolean =>
      Object.entries(schema.properties ?? {}).some(
        ([name, child]) =>
          forbiddenInput.test(name) || containsAuthority(child),
      ) || !!(schema.items && containsAuthority(schema.items));
    if (containsAuthority(d.inputSchema))
      ctx.addIssue({
        code: "custom",
        message: "Authority/credential inputs are forbidden",
      });
    const mapping =
      d.execution.kind === "POLICY_OPERATION"
        ? d.execution.arguments
        : d.execution.kind === "SHOPIFY_STOREFRONT_QUERY"
          ? d.execution.variables
          : d.execution.query;
    for (const [name, m] of Object.entries(mapping))
      if ("input" in m && !Object.hasOwn(properties, m.input))
        ctx.addIssue({
          code: "custom",
          path: ["execution", name],
          message: "Unknown mapped input",
        });
    if (d.execution.kind === "EXTERNAL_HTTP")
      for (const [name, mapping] of Object.entries(d.execution.query))
        if ("input" in mapping) {
          const target = properties[mapping.input];
          const type =
            target &&
            (Array.isArray(target.type) ? target.type[0] : target.type);
          if (
            forbiddenExternalInput.test(mapping.input) ||
            !["string", "integer", "boolean"].includes(type ?? "")
          )
            ctx.addIssue({
              code: "custom",
              path: ["execution", "query", name],
              message: "External mappings require a top-level scalar input",
            });
        }
  });
const draftObject = boundedJson(65536).refine(
  (v) => !!v && typeof v === "object" && !Array.isArray(v),
);
export const CommerceToolDraftDefinitionSchema = z
  .strictObject({
    ...identity,
    inputSchema: draftObject,
    execution: draftObject,
    responseTemplate: draftObject,
  })
  .refine(definitionFitsStorage, { message: DEFINITION_SIZE_MESSAGE });
export type CommerceToolDefinition = z.infer<
  typeof CommerceToolDefinitionSchema
>;
export type CommerceToolDraftDefinition = z.infer<
  typeof CommerceToolDraftDefinitionSchema
>;
export type GrantedTool = z.infer<typeof GrantedToolSchema>;
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;
/** Commerce owns schema-backed GraphQL parsing, restrictions and output derivation. */
export interface CommerceDefinitionCompiler {
  compile(
    execution: CommerceToolDefinition["execution"],
    input: SubsetSchema,
  ): {
    outputSchema: SubsetSchema;
    validateMappedArguments: (
      mapping: CommerceToolDefinition["execution"],
    ) => boolean;
  };
}
function externalOutputSchema(execution: ExternalHttpExecution): SubsetSchema {
  return {
    type: "object",
    properties: { values: execution.resultSchema },
    required: ["values"],
    additionalProperties: false,
  };
}
function scalarSchema(schema: SubsetSchema | undefined) {
  const type =
    schema && (Array.isArray(schema.type) ? schema.type[0] : schema.type);
  return (
    !!schema && ["string", "integer", "number", "boolean"].includes(type ?? "")
  );
}
function visualPublicationCompatible(execution: ExternalHttpExecution) {
  if (execution.responseProcessing.kind === "JAVASCRIPT") return true;
  const processing = execution.responseProcessing;
  const schema = execution.resultSchema;
  if (processing.kind === "LIST") {
    const items = schema.properties?.items;
    if (
      !items ||
      items.type !== "array" ||
      !(schema.required ?? []).includes("items")
    )
      return false;
    if (Object.keys(schema.properties ?? {}).some((name) => name !== "items"))
      return false;
    if (items.minItems !== undefined && items.minItems > 0) return false;
    if (items.maxItems !== undefined && items.maxItems < processing.limit)
      return false;
  }
  const output =
    processing.kind === "OBJECT" ? schema : schema.properties?.items?.items;
  if (
    !output ||
    output.type !== "object" ||
    !output.properties ||
    output.additionalProperties !== false
  )
    return false;
  const fields = processing.fields;
  if (
    Object.keys(output.properties).some(
      (name) =>
        !Object.hasOwn(fields, name) || !scalarSchema(output.properties![name]),
    )
  )
    return false;
  if (
    Object.keys(fields).some((name) => !Object.hasOwn(output.properties!, name))
  )
    return false;
  return (output.required ?? []).every((name) => !fields[name]?.omitIfMissing);
}
function at(schema: SubsetSchema, path: string) {
  let current: SubsetSchema | undefined = schema;
  for (const part of path.split(".")) current = current?.properties?.[part];
  return current;
}
export function validateDefinitionForPublication(
  raw: unknown,
  compiler: CommerceDefinitionCompiler,
) {
  const definition = CommerceToolDefinitionSchema.parse(raw);
  if (
    definition.execution.kind === "EXTERNAL_HTTP" &&
    !visualPublicationCompatible(definition.execution)
  )
    throw new TypeError(
      "External visual projection is incompatible with resultSchema",
    );
  const compiled =
    definition.execution.kind === "EXTERNAL_HTTP"
      ? {
          outputSchema: externalOutputSchema(definition.execution),
          validateMappedArguments: () => true,
        }
      : compiler.compile(definition.execution, definition.inputSchema);
  if (!compiled.validateMappedArguments(definition.execution))
    throw new TypeError("Invalid variable/operation mapping");
  const template = definition.responseTemplate;
  const schema =
    template.kind === "text"
      ? compiled.outputSchema
      : at(compiled.outputSchema, template.itemsPath)?.items;
  if (!schema) throw new TypeError("Unknown template items path");
  const text = template.kind === "text" ? template.text : template.item;
  for (const match of text.matchAll(/\{\{(?:result|item)\.([^{}]+)\}\}/g)) {
    const target = at(schema, match[1]);
    const type =
      target && (Array.isArray(target.type) ? target.type[0] : target.type);
    if (!type || ["object", "array"].includes(type))
      throw new TypeError("Unknown or nonscalar template path");
  }
  return definition;
}
export function definitionToMcpDescriptor(definition: CommerceToolDefinition) {
  const d = CommerceToolDefinitionSchema.parse(definition);
  return {
    name: d.name,
    description: d.description,
    inputSchema: d.inputSchema,
  };
}
export function mapToolArguments(
  definition: CommerceToolDefinition,
  raw: unknown,
) {
  const input = compileSubset(definition.inputSchema, "input").parse(raw);
  const mapping =
    definition.execution.kind === "POLICY_OPERATION"
      ? definition.execution.arguments
      : definition.execution.kind === "SHOPIFY_STOREFRONT_QUERY"
        ? definition.execution.variables
        : definition.execution.query;
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, m] of Object.entries(mapping)) {
    if ("literal" in m) result[key] = m.literal;
    else if (Object.hasOwn(input, m.input)) {
      const value = input[m.input];
      if (
        definition.execution.kind === "EXTERNAL_HTTP" &&
        !ExternalQueryValueSchema.safeParse(value).success
      )
        throw new TypeError("Invalid external mapped scalar");
      result[key] = value;
    } else if (!m.omitIfMissing) throw new TypeError("Missing mapped input");
  }
  return result;
}
export const toolHashInput = (definition: CommerceToolDefinition) => ({
  contractVersion: ContractVersionSchema.value,
  definition: CommerceToolDefinitionSchema.parse(definition),
});
/** Publication adapters supply the actual highest published version from persistence. */
export function validateDefinitionVersion(
  proposed: string,
  highestPublished: string | null,
) {
  SemverSchema.parse(proposed);
  if (highestPublished === null) return proposed === "1.0.0";
  SemverSchema.parse(highestPublished);
  return gt(proposed, highestPublished);
}
export const CommerceToolIdentitySchema = z.strictObject({
  id: IdSchema,
  name: ToolNameSchema,
  enabled: z.boolean(),
});
export const CommerceToolRevisionIdentitySchema = z.strictObject({
  toolId: IdSchema,
  toolRevisionId: IdSchema,
  definitionVersion: SemverSchema,
  contentHash: HashSchema,
});
export const POLICY_OPERATION_DESCRIPTORS = POLICY_OPERATIONS.map(
  (operation) => ({ operation, operationVersion: "1.0.0" as const }),
);
