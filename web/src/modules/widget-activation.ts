import type { ModuleState } from "./contracts";
import { verifyWidgetPackage, type VerifiedWidgetPackageIdentity } from "./widget-package-verification";
import { parseWidgetPresentation, requiredPresentationFacts, type PresentationFactName } from "./widget-presentation";

export interface WidgetActivationReview {
  readonly accountId: string;
  readonly generation: string;
  readonly pin: string;
  readonly identity: VerifiedWidgetPackageIdentity;
  readonly facts: readonly PresentationFactName[];
}
export interface WidgetActivationConsent extends WidgetActivationReview {
  readonly allowOpen: boolean;
}
export interface WidgetActivationHost {
  isAllowed(): boolean;
  subscribe(listener: () => void): () => void;
  openOwnModule(mod: ModuleState, bindingId: string): void;
}
// A persisted public key is not a trust root. The current user supplies the
// pin again through the trusted host, and approves these exact facts.
export function reviewWidgetActivation(mod: ModuleState, pin: string, accountId: string): WidgetActivationReview {
  const installation = mod.widget_package;
  if (!accountId || !installation || mod.install_scope !== "local" ||
      mod.installed_by !== accountId || installation.publicKey !== pin) {
    throw new Error("Widget activation identity mismatch");
  }
  const verified = verifyWidgetPackage(installation.envelope, pin);
  if (verified.identity.moduleId !== mod.module_id || verified.identity.moduleVersion !== mod.version ||
      verified.manifest !== JSON.stringify(mod.manifest)) throw new Error("Widget activation manifest mismatch");
  const facts = requiredPresentationFacts(parseWidgetPresentation(verified.presentation));
  if (facts.length && !mod.manifest.permissions?.includes("telemetry:read")) {
    throw new Error("Widget telemetry permission missing");
  }
  return Object.freeze({accountId, generation:installation.generation, pin, identity:verified.identity, facts});
}
export function matchesWidgetActivation(a: WidgetActivationReview, b: WidgetActivationReview): boolean {
  return a.accountId === b.accountId && a.generation === b.generation && a.pin === b.pin &&
    a.identity.moduleId === b.identity.moduleId && a.identity.moduleVersion === b.identity.moduleVersion &&
    a.identity.publisherKeySha256 === b.identity.publisherKeySha256 &&
    a.identity.manifestSha256 === b.identity.manifestSha256 &&
    a.identity.artifactSha256 === b.identity.artifactSha256 &&
    a.identity.packageSha256 === b.identity.packageSha256 &&
    a.facts.length === b.facts.length && a.facts.every((fact,i)=>fact===b.facts[i]);
}
