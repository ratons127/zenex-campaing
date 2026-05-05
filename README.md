# Zenex Campaign Dashboard

This app connects to WHMCS, polls recent sales every minute, and shows coupon-based commission data for hosting services only.

## What it does

- Reads paid invoices from WHMCS.
- Matches invoices with recent orders to find the applied coupon code.
- Reads transactions to get the Stripe fee and refund amount.
- Counts only hosting invoice items that belong to allowed hosting groups.
- Calculates salesperson commission as `hosting amount * 40%`.
- Reduces commission automatically if the eligible hosting sale is refunded.
- Can push every coupon sale row into Odoo through either:
  - Odoo JSON-RPC model upsert
  - direct HTTP JSON payload mode for custom Odoo endpoints

## API endpoints

- `GET /api/health`
- `GET /api/sales`
- `GET /api/sales/export.csv`
- `POST /api/sync`
- `GET /api/odoo/health`
- `POST /api/odoo/sync`

## Odoo export modes

### 1. `jsonrpc_model`

Uses the Odoo external API and upserts one model row per coupon sale.

### 2. `http_json`

Sends one JSON body per coupon sale to a custom Odoo endpoint. The payload format is:

```json
{
  "customer_name": "Rayta Islam",
  "coupon_code": "1391",
  "incoming_date": "2026-05-03",
  "description": "Mixed commission test",
  "invoice_number": "213436756723323",
  "product": [
    {
      "product_ref": "ZenFlexible",
      "quantity": 1,
      "product_amount": 197.76
    }
  ],
  "stripe_fee": 9.5,
  "total_amount": 209.08,
  "campaign_order_id": "38473e2",
  "invoice_id": "910",
  "client_email": "client@example.com",
  "payment_method": "stripe",
  "refund_amount": 0,
  "commission_amount": 37.82,
  "external_key": "910:4010",
  "source_payload": {}
}
```

`product` is generated from invoice line items, so mixed invoices can be sent as nested product arrays.

## Environment

Set these for HTTP payload mode:

- `ODOO_SYNC_MODE=http_json`
- `ODOO_URL=https://your-odoo-domain.com`
- `ODOO_HTTP_ENDPOINT=/api/coupon-sales`
- `ODOO_HTTP_METHOD=POST`
- `ODOO_HTTP_HEADERS_JSON={"Authorization":"Bearer your-token"}`
