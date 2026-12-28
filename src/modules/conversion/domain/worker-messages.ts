import type { ConversionOptions, ConversionResult, SourceDocument } from "./pipeline.ts";
import type { DetectedImportInput } from "./input/split-input.ts";

export type ConversionWorkerRequest =
  | { type: "convert"; id: string; sources: SourceDocument[]; options: Omit<ConversionOptions, "signal"> }
  | { type: "detect"; id: string; content: string }
  | { type: "cancel"; id: string };

export type ConversionWorkerResponse =
  | { id: string; result: ConversionResult }
  | { id: string; input: DetectedImportInput }
  | { id: string; error: string };
