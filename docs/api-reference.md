# Google Cloud Storage Bridge API reference

For operators. The extension is a manifest only. It exposes two analytics surfaces and the grants for them. It has no function, route, table, schedule, event or error of its own.

## Contents

1. [Surfaces](#surfaces)
2. [Grants](#grants)
3. [Settings](#settings)
4. [Other surfaces](#other-surfaces)

## Surfaces

| Surface | Target | Vendor field | Meaning |
|---|---|---|---|
| `analytics_read` | `install-bound` | sink vendor `gcs` | Read from objects in a Google Cloud Storage bucket into a dataset. |
| `analytics_write` | `install-bound` | source vendor `gcs` | Write a dataset out to objects in a Google Cloud Storage bucket. |

`install-bound` means the operator binding supplies the target.

## Grants

| Domain | Action | Qualifier | Meaning |
|---|---|---|---|
| `databridge` | `read_analytics` | `*` | Declares the `analytics_read` surface: read from objects in a Google Cloud Storage bucket into a dataset. |
| `databridge` | `write_analytics` | `*` | Declares the `analytics_write` surface: write a dataset out to objects in a Google Cloud Storage bucket. |
| `egress` | `fetch` | `@binding` | Outbound requests go to the host that the operator binding supplies. |

## Settings

The extension declares no install settings. It declares four feature flags, all with scope `project`:

| Flag | Type | Default | Scope | What changes when it is on |
|---|---|---|---|---|
| `enable_versioning` | boolean | `false` | project | Enable object versioning queries and restore-specific-generation operations. |
| `enable_lifecycle_policies` | boolean | `false` | project | Enable lifecycle policy declaration via the lifecycle.set surface. |
| `enable_pubsub_notifications` | boolean | `false` | project | Enable the background-tick Pub/Sub poll for bucket-event notifications. |
| `audit_signed_url_generation` | boolean | `false` | project | Opt-in audit-ledger entry per signed URL generated. |

## Other surfaces

`console` is `null`. The extension declares no storage surface, no webhook permission and no webhook route.
