## Entity-Relationship Diagram — BidQuantum (Supabase/PostgreSQL)

Source of truth: `supabase/migrations/0001_init.sql`.
All primary keys are UUIDs; `legacy_id` columns preserve old SQLite IDs
for idempotent migration. Monetary columns are `NUMERIC`, timestamps are
`TIMESTAMPTZ`. `profiles.id` references `auth.users(id)` (Supabase Auth).

```mermaid
erDiagram
    auth_users ||--|| profiles : "has"
    profiles ||--o{ items : "sells"
    profiles ||--o{ bids : "places"
    items   ||--o{ bids : "receives"
    profiles ||--o| user_analytics : "has"
    profiles ||--o{ user_verification : "submits"
    user_verification ||--o{ verification_documents : "contains"
    user_verification ||--o{ verification_logs : "logged in"
    profiles ||--o{ payments : "makes"
    items    ||--o{ payments : "for"
    payments ||--o{ escrow_holds : "secures"
    profiles ||--o{ payment_methods : "stores"
    profiles ||--o{ transactions : "earns/spends"

    profiles {
        uuid id PK
        integer legacy_id UK
        string username
        string email UK
        string city
        string phone
        string profile_picture
        boolean is_admin
        string role
        string verification_status
        string stripe_account_id
        timestamptz created_at
        timestamptz updated_at
    }

    items {
        uuid id PK
        integer legacy_id UK
        string title
        uuid seller_id FK
        string seller_name
        text item_detail
        integer hearts
        numeric starting_price
        numeric current_bid
        numeric previous_bid
        text product_details
        numeric predicted_starting_price
        string image_url
        string status
        uuid winner_id FK
        timestamptz list_date
        timestamptz end_time
        timestamptz created_at
        timestamptz updated_at
    }

    bids {
        uuid id PK
        integer legacy_id UK
        uuid item_id FK
        uuid user_id FK
        string username
        numeric bid_amount
        timestamptz bid_time
        string payment_status
        string payment_intent_id
    }

    user_analytics {
        uuid id PK
        uuid user_id FK,UK
        integer total_bids
        integer won_bids
        integer lost_bids
        numeric average_win_amount
        numeric average_bid_amount
        numeric win_rate
        numeric aggressiveness_score
        timestamptz last_updated
    }

    user_verification {
        uuid id PK
        uuid user_id FK
        string full_name
        date date_of_birth
        text address
        string city
        string state
        string zip_code
        string country
        string id_type
        string id_number
        string phone_number
        jsonb documents
        string status
        timestamptz submitted_at
        timestamptz reviewed_at
        text rejection_reason
        text admin_note
    }

    verification_documents {
        uuid id PK
        uuid verification_id FK
        uuid user_id FK
        string filename
        string original_name
        string file_path
        bigint file_size
        string mime_type
        timestamptz uploaded_at
    }

    verification_logs {
        uuid id PK
        uuid verification_id FK
        uuid user_id FK
        string action
        text description
        uuid performed_by FK
        timestamptz performed_at
    }

    payments {
        uuid id PK
        string payment_intent_id UK
        uuid user_id FK
        uuid item_id FK
        numeric amount
        string currency
        string status
        string payment_type
        jsonb metadata
        timestamptz created_at
        timestamptz processed_at
        string refund_id
        timestamptz refunded_at
    }

    escrow_holds {
        uuid id PK
        string payment_intent_id UK
        uuid item_id FK
        uuid winner_id FK
        uuid seller_id FK
        numeric amount
        string status
        timestamptz created_at
        timestamptz released_at
    }

    transactions {
        uuid id PK
        string payment_intent_id
        uuid user_id FK
        uuid item_id FK
        string transaction_type
        numeric amount
        numeric fee
        numeric net_amount
        string status
        text description
        timestamptz created_at
        timestamptz processed_at
    }

    payment_methods {
        uuid id PK
        uuid user_id FK
        string stripe_payment_method_id
        string type
        string last4
        string brand
        integer expiry_month
        integer expiry_year
        boolean is_default
        timestamptz created_at
    }

    stripe_events {
        string event_id PK
        string event_type
        timestamptz processed_at
    }
```

### Notes

- `bids` rows are created **only** by the `place_bid()` Postgres
  function (row-locked transaction); clients cannot insert bids directly
  (RLS denies it, EXECUTE revoked from anon/authenticated).
- `user_verification.documents` stores private-bucket object paths, not
  public URLs; access is via signed URLs from the backend.
- `stripe_events` provides webhook idempotency.
