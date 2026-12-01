# Google Cloud Storage Bridge usage guide

For integrators and operators. Each task starts from a project and ends in a result you can check. The extension has no function, route or Console page, so every task is an operator action on the project: install and bind. The [README](README.md) has the requirements and the settings.

## Contents

1. [Install the bridge and bind a dataset](#1-install-the-bridge-and-bind-a-dataset)
2. [Follow the data from end to end](#2-follow-the-data-from-end-to-end)
3. [Change a setting](#3-change-a-setting)
4. [Rotate the credentials](#4-rotate-the-credentials)
5. [Stop the bridge and remove its data](#5-stop-the-bridge-and-remove-its-data)

## 1. Install the bridge and bind a dataset

**Goal:** Connect a dataset to Google Cloud Storage.

**Before you start**

- A project (`<project-slug>`) and an operator who can install an extension and set a binding.
- A dataset `<dataset-slug>`.
- The Google Cloud Storage target and the connection details listed in [Requirements](README.md#3-requirements).

**Steps**

1. Install Google Cloud Storage Bridge (`google-cloud-storage-bridge`) from the catalogue. Expected result: the extension is installed and asks for no install settings.
2. Have an operator set the binding with the connection details. Expected result: the platform holds them. The extension never receives a secret.
3. Bind the `analytics_read` surface, the `analytics_write` surface, or both, to `<dataset-slug>`.

**Check**

- Rows of objects in a Google Cloud Storage bucket appear in `<dataset-slug>` through `analytics_read`, and rows of `<dataset-slug>` appear in objects in a Google Cloud Storage bucket through `analytics_write`.

**When it goes wrong**

- Nothing moves: no binding names this extension, or the binding is confined to another dataset.
- The connection is refused: the host is not on the egress allowlist.
- Authentication fails: the credentials in the binding are missing or belong to another account.

**Next:** [Follow the data from end to end](#2-follow-the-data-from-end-to-end).

## 2. Follow the data from end to end

**Goal:** Know what arrives, where it is stored and what leaves.

- **Arrives (`analytics_read`):** rows from objects in a Google Cloud Storage bucket, read by the platform driver into `<dataset-slug>` under the `read_analytics` grant.
- **Stored:** in the dataset, by the platform. The extension itself stores nothing and creates no table.
- **Leaves (`analytics_write`):** rows of `<dataset-slug>`, written by the platform driver to objects in a Google Cloud Storage bucket under the `write_analytics` grant.
- **Where it goes:** only to the host the operator binding supplies (the `egress` `fetch` grant on `@binding`).

**Check:** the Check step of task 1 shows both directions.

**Next:** [Change a setting](#3-change-a-setting).

## 3. Change a setting

**Goal:** Change how the bridge behaves.

The extension declares four project-scope feature flags, all `false` by default: `enable_versioning`, `enable_lifecycle_policies`, `enable_pubsub_notifications`, `audit_signed_url_generation`. Each one is described in the [README](README.md#4-install-and-configure) and the [API reference](api-reference.md#settings).

**Steps**

1. Turn the flag on or off for the project.
2. Run the transfer again.

**Check:** the behaviour the flag names is present or absent.

**Next:** [Rotate the credentials](#4-rotate-the-credentials).

## 4. Rotate the credentials

**Goal:** Replace the credentials for Google Cloud Storage without changing the extension.

**Steps**

1. Enter the new credentials in the binding.
2. Remove the old credentials.

The extension holds no credential, so it stays as it is.

**Check:** a transfer succeeds with the new credentials.

**When it goes wrong:** authentication fails when the new credentials belong to another account or lack the access described in [Requirements](README.md#3-requirements).

**Next:** [Stop the bridge and remove its data](#5-stop-the-bridge-and-remove-its-data).

## 5. Stop the bridge and remove its data

**Goal:** Stop the flow and leave nothing behind.

**Steps**

1. Remove the binding. The flow stops.
2. Remove the credentials.
3. Uninstall the extension from the project.

The extension stores nothing, so it has no data of its own to remove. Rows already written to the dataset or to Google Cloud Storage stay where they are.
