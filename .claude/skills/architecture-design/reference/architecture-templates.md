# Architecture Design Templates

Stack-agnostic starting points — swap the bracketed placeholders for the project's actual services, protocols, and stores. Don't leave a placeholder's implied default (a specific framework, database, or image) in a design meant for a different stack.

## Sequence Diagram Template (Mermaid)

```mermaid
sequenceDiagram
    participant C as Client
    participant G as API Gateway
    participant S as Backend Service
    participant DB as Primary Datastore
    participant EXT as External System

    C->>G: POST /api/v1/{resource}
    G->>S: Forward request
    S->>S: Validate input
    S->>DB: Write {resource}
    DB-->>S: Ack
    S->>EXT: Sync / notify (if applicable)
    EXT-->>S: Ack
    S-->>G: 201 Created + {ResourceResponse}
    G-->>C: 201 Created
```

## C4 System Context Diagram (Mermaid)

```mermaid
graph TB
    User[fa:fa-user End User]
    Client[Client<br/>Web / Mobile]
    Backend[Backend Service]
    DB[(Primary Datastore)]
    Cache[(Cache)]
    EXT[External System<br/>e.g. auth, real-time sync]

    User --> Client
    Client -->|API| Backend
    Backend -->|Persist| DB
    Backend -->|Cache| Cache
    Backend -->|Integrate| EXT
```

## Deployment Topology — Dev Environment (Docker Compose)

```yaml
version: '3.9'
services:
  database:
    image: <db-image>:<verify-current-tag>
    environment:
      <DB_NAME_VAR>: mydb
      <DB_USER_VAR>: app
      <DB_PASSWORD_VAR>: app
    ports: ['<db-port>:<db-port>']
    volumes: ['dbdata:/var/lib/<db>/data']

  cache:
    image: <cache-image>:<verify-current-tag>
    ports: ['<cache-port>:<cache-port>']

  backend:
    build: ./backend
    ports: ['<app-port>:<app-port>']
    environment:
      DATABASE_URL: <driver>://database:<db-port>/mydb
    depends_on: [database, cache]

volumes:
  dbdata:
```

Check current image tags before filling this in — pin to what's actually current, not whatever was last written here.

---

For API contracts, use the `openapi-spec-generation` skill — this skill doesn't carry its own copy of that template, a second copy is a second thing to keep in sync. Architecture Decision Records don't need a template file at all: Context / Decision / Consequences, drafted directly in the response.
