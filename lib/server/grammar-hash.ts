import { createHash } from "node:crypto";
import { canonicalJson, orderedGrammarCases, type GrammarCaseInput } from "../credit-contract";

export function grammarInputHash(cases: GrammarCaseInput[]) {
  return createHash("sha256").update(canonicalJson(orderedGrammarCases(cases))).digest("hex");
}
