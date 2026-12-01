# Google Cloud Storage Bridge

Google Cloud Storage Bridge (slug `google-cloud-storage-bridge`) connects Google Cloud Storage to datasets: one surface reads from objects in a Google Cloud Storage bucket into a dataset, and the other writes a dataset out to it. The connection comes from the binding that an operator sets when the bridge is installed in a project, and a platform driver runs the connection. The extension is a manifest only and carries no code of its own.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

1. Install the extension in `<project-slug>` from the catalogue ([Install and configure](#4-install-and-configure)).
2. Have an operator create the binding that carries the connection details for Google Cloud Storage ([Requirements](#3-requirements)).
3. Bind the `analytics_read` surface, the `analytics_write` surface, or both, to the dataset `<dataset-slug>`.

Once the bridge is bound, a dataset the binding feeds or reads is queried with SQL through the SDK (`@k9o/core`, `K9O_API_KEY` in the environment):

`snippets/illustrative/query-the-dataset.ts`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
import { createClient, KError } from "@k9o/core";

const k9o = createClient({
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
  apiKey: process.env.K9O_API_KEY,
});

try {
  const { data, meta } = await k9o.query("SELECT * FROM dataset.<dataset-slug> LIMIT 10");
  console.log(data, meta.truncated);
} catch (e) {
  if (e instanceof KError) console.error(e.code, e.message);
  else throw e;
}
```

`query` returns `{ data, meta }`: `data` is the array of rows and `meta.truncated` is `true` when the row cap cut the result short. A failure throws `KError`, and the catch block prints its `code` and `message`.

The [usage guide](usage-guide.md) walks through the tasks. The `<org-slug>`, `<project-slug>` and `<dataset-slug>` placeholders are listed in [section 8](#8-placeholders).

## 2. What it does and does not do

**It does**

- Declare the `analytics_read` surface (sink vendor `gcs`) and the `analytics_write` surface (source vendor `gcs`). Both targets are `install-bound`: the operator binding supplies them.
- Request three grants or fewer, and nothing else: `databridge` `read_analytics` and `write_analytics`, and `egress` `fetch` on `@binding`.
- Leave the connection to the platform driver and the operator binding.

**It does not**

- Contain or run any code. It has no Console page, no runtime API, no background logic, no function, no tables and no migrations.
- Hold, receive or declare a credential. The binding carries the connection details.
- Ask for document, collection, table, attribute or webhook access.
- Declare an install setting (it declares four project-scope feature flags, all off by default).

## 3. Requirements

- A Google Cloud Storage bucket that the platform driver can reach from the operator binding.
- A binding that carries the service account. The extension never receives the private key.

Platform: a project in which an operator can install an extension and create a binding.

## 4. Install and configure

Install the extension in the project from the catalogue, then have an operator set the binding. The extension declares no install settings. It declares four project-scope feature flags:

| Flag | Type | Default | Scope | What changes when it is on |
|---|---|---|---|---|
| `enable_versioning` | boolean | `false` | project | Enable object versioning queries and restore-specific-generation operations. |
| `enable_lifecycle_policies` | boolean | `false` | project | Enable lifecycle policy declaration via the lifecycle.set surface. |
| `enable_pubsub_notifications` | boolean | `false` | project | Enable the background-tick Pub/Sub poll for bucket-event notifications. |
| `audit_signed_url_generation` | boolean | `false` | project | Opt-in audit-ledger entry per signed URL generated. |

## 5. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| No data moves in either direction | No binding names this extension, or the binding is not confined to the dataset. | Create or correct the binding for `<dataset-slug>`. |
| The connection is refused | The host is not on the egress allowlist, or the binding names the wrong host. | Correct the binding and the allowlist. |
| Authentication fails | The binding holds missing, expired or wrong credentials. | Enter the credentials again in the binding. |
| Bucket events do not arrive | Bucket notifications are read by pulling a Cloud Pub/Sub subscription, and `enable_pubsub_notifications` is off. | Turn `enable_pubsub_notifications` on for the project. |

## 6. What it stores and where it sends data

The extension stores nothing and creates no table. It holds no credential and carries no pricing.

What leaves the platform is decided by the platform driver and the operator binding. The extension holds an `egress` `fetch` grant on `@binding`, so the platform driver reaches only the host that the operator binding supplies. The extension names no host. The `analytics_write` surface sends the rows of a dataset to objects in a Google Cloud Storage bucket; the `analytics_read` surface reads from objects in a Google Cloud Storage bucket into a dataset.

## 7. Limits

The extension sets no rate limit, payload cap, page size or timeout. Limits that apply to a transfer come from the platform driver and from Google Cloud Storage.

## 8. Placeholders

| Placeholder | Stands for | Where to find it |
|---|---|---|
| `<project-slug>` | The slug of the project that installs the extension. | The project settings. |
| `<dataset-slug>` | The dataset that the surface reads into or writes from. | The dataset list of the project. |
| `<org-slug>` | Your organization slug. | The Console, in the organization settings. |

## 9. Where to go next

- [Usage guide](usage-guide.md): install the bridge, follow the data, change a setting, stop it.
- [API reference](api-reference.md): surfaces, grants and settings.
