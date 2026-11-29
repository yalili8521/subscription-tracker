// Per-worker environment for tests. api/lib/auth refuses to load without a session secret.
process.env.SESSION_SECRET ||= "test-session-secret";
