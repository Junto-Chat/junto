-- ADR 0050: where an AI's model access comes from: 'subscription', 'apiKey', or NULL (environment as is).
ALTER TABLE agents ADD COLUMN auth TEXT;
