/**
 * k9o-google-cloud-storage-bridge — Google Cloud Storage connector.
 *
 * Surface-only: a platform driver runs this bridge, so the manifest declares
 * the two analytics surfaces (Cloud Storage as a source and as a sink) with the
 * databridge grants and egress from the operator binding. The manifest uses the
 * `defineManifest` builder.
 *
 *  - pricing is omitted: the connector carries no platform charge.
 *  - There is no `webhooks` permission and no `webhook_ingress`: bucket
 *    notifications are read by pulling a Cloud Pub/Sub subscription, not pushed.
 *  - There is no `surfaces.storage` and no storage delegation: the bridge acts
 *    on the customer's own bucket and makes no `k9o.storage.*` calls. Egress is
 *    `egress:fetch["@binding"]`, the host named in the operator binding.
 *  - Only the four boolean toggles are manifest feature flags (a flag default is
 *    boolean-only). Numeric and string settings (signed-URL lifetime, poll
 *    interval, default region) belong to the connection config in src/auth.ts.
 *  - `console` is null.
 *  - There is no schema block: the canonical five-table bridge-state schema is
 *    emitted by src/migrations.ts.
 */

import { defineManifest } from "@k9o/extension-manifest";

export const manifest = defineManifest({
  slug: "google-cloud-storage-bridge",
  name: "Google Cloud Storage",
  version: "1.0.3",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev",
  },
  description:
    "Declares two analytics data-bridge surfaces for Google Cloud Storage, bound at install time: one with Cloud Storage as a source and one as a sink. Outbound requests go only to the host named in the install binding.",
  permissions: [
    // No documents, collections, attributes or webhooks grants. The extension ships no function, so nothing calls them; a webhook subscription needs a declared verification scheme and a handler.
    // The databridge grants name the two surfaces; there is no extension code, no state table (a surface-only release ships the canonical empty bundle), and egress hosts come from the operator binding.
    { domain: "databridge", action: "write_analytics", qualifier: "*" },
    { domain: "databridge", action: "read_analytics", qualifier: "*" },
    { domain: "egress", action: "fetch", qualifier: "@binding" },
  ],
  surfaces: {
    // No extension code: a platform driver runs this bridge. Direction is the surface; the kind is the vendor field.
    console: null,
    analytics_write: { target: "install-bound", source_vendor: "gcs" },
    analytics_read: { target: "install-bound", sink_vendor: "gcs" },
  },
  attribution: {
    built_by: "kilimanjaro",
    function_category: "data-bridge",
  },
  featureFlags: [
    { key: "enable_versioning", default: false, description: "Enable object versioning queries + restore-specific-generation operations.", scope: "project" },
    { key: "enable_lifecycle_policies", default: false, description: "Enable lifecycle policy declaration via the lifecycle.set surface.", scope: "project" },
    { key: "enable_pubsub_notifications", default: false, description: "Enable the background-tick Pub/Sub poll for bucket-event notifications.", scope: "project" },
    { key: "audit_signed_url_generation", default: false, description: "Opt-in audit-ledger entry per signed URL generated.", scope: "project" },
  ],
  listing: {
    tagline: "Connect K9O to Google Cloud Storage",
    description:
      "**Google Cloud Storage Bridge for K9O.** Declares two analytics data-bridge surfaces, one with Cloud Storage as a source and one as a sink, bound at install time. Requests the databridge analytics grants and outbound access to the install-bound host. No Console or runtime API.",
    categories_secondary: ["storage", "object-store", "gcp"],
    keywords: ["gcp", "gcs", "storage", "object-store", "analytics"],
  },
});
