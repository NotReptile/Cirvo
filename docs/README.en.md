# Cirvo documentation

English · [Русский](README.md)

Start with the [quick start](../README.md#quick-start) or [run Cirvo locally](runbooks/local-development.en.md).
Check the [changelog](../CHANGELOG.md) for upgrade notes and the [security policy](../SECURITY.md) for reporting issues.
RU marks a Russian guide. Mixed guides contain sections in both languages.

## Host a server

| Guide | Purpose |
| --- | --- |
| [Single-node deployment](runbooks/single-node.en.md) | Install, configure, verify and upgrade a Linux server |
| [Mini PC setup](runbooks/server-setup-minipc.md) (RU) | Prepare the OS, Docker, firewall and DNS |
| [Backups and recovery](runbooks/backup-and-restore.md) (RU) | Back up and restore server data |
| [Diagnostics](runbooks/diagnostics.md) (RU) | Troubleshoot connection and service failures |
| [Environment template](../deploy/.env.example) (RU comments) | Look up configuration variables |

## Use or release the Windows client

- [Windows client guide](runbooks/windows-client.en.md) covers installation, login, calls, themes and the assistant.
- [Desktop releases](runbooks/desktop-release.md) (RU) covers building and publishing a Windows release.

## Develop Cirvo

- [Local development](runbooks/local-development.en.md) walks through starting the services and checking message delivery.
- Architecture guides (mixed) cover [service boundaries](architecture/overview.md), [repository layout](architecture/monorepo-structure.md), [backend modules](architecture/backend-modules.md), [the desktop client](architecture/client-architecture.md) and [realtime and calls](architecture/realtime-and-calls.en.md).
- See the [domain model](database/domain-model.md) and [migration strategy](database/migrations-strategy.md) for database changes.
- Review the [API overview](api/overview.md) (mixed), [permissions](api/permissions.md) (RU), [presence](api/presence.md) and [shared contracts](../libs/contracts/README.md).
- Read the [security model](security/overview.en.md), [deployment environments](deployment/environments.md) (mixed) and [engineering conventions](engineering/conventions.md) (mixed).
- Browse [architecture decisions](adr/), including the [SFU media path](adr/adr-sfu-media-path.md) (RU).
