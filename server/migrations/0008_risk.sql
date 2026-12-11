-- jev risk score (0-4) of an outward confirmation.
ALTER TABLE mcp_confirmations ADD COLUMN risk_level REAL;
ALTER TABLE mcp_confirmations ADD COLUMN risk_confidence REAL;
