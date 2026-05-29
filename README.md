# animus-subject-zammad

Zammad ticket subject backend for Animus.

## Install

```bash
animus plugin install launchapp-dev/animus-subject-zammad --signature-policy strict
```

## Configuration

Required environment:

- `ZAMMAD_BASE_URL`, for example `https://zammad.example.com`
- `ZAMMAD_TOKEN` (`ZAMMAD_AUTH_TOKEN` is accepted as an alias)
- `ZAMMAD_DEFAULT_GROUP`
- `ZAMMAD_DEFAULT_CUSTOMER`

Optional environment:

- `ZAMMAD_QUERY` applies a local text query to list calls.
- `ZAMMAD_READY_STATE`, `ZAMMAD_IN_PROGRESS_STATE`,
  `ZAMMAD_BLOCKED_STATE`, `ZAMMAD_DONE_STATE`, and
  `ZAMMAD_CANCELLED_STATE` map Zammad states to Animus statuses.
- `ZAMMAD_HIGH_PRIORITY`, `ZAMMAD_MEDIUM_PRIORITY`, and
  `ZAMMAD_LOW_PRIORITY` map Zammad priorities to Animus priority values.

## Subject Kind

This plugin serves `zammad.ticket` subjects. Subject ids are shaped as:

```text
zammad.ticket:42
```

The plugin reads and writes Zammad ticket title, state, priority, group,
customer, owner, pending time, article comments, and time accounting. Raw Zammad
ticket metadata is preserved in `custom`.
