import { z } from "zod";

const artifact = z.strictObject({
  path: z.string(),
  bytes: z.number().int().min(1).max(4194304),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const bootstrap = z
  .strictObject({
    id: z.string().regex(/^BorisType\.RuntimeBootstrap\.B[a-f0-9]{64}$/),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
    apiVersion: z.literal(1),
    targetFramework: z.literal("net9.0"),
    buildId: z
      .string()
      .regex(/^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/)
      .refine((id) => id !== "00000000-0000-0000-0000-000000000000"),
    entryAssembly: z.string(),
    files: z.array(artifact).length(2),
  })
  .refine(
    ({ id, entryAssembly, files }) =>
      entryAssembly === id + ".dll" &&
      files.some((file) => file.path === entryAssembly) &&
      files.some((file) => file.path === id + ".deps.json"),
  );

export const bundleManifestSchema = z.strictObject({ schemaVersion: z.literal(2), bootstrap });
