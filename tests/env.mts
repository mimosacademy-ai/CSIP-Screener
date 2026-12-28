/** Import first: lets the pure tests load modules that expect a database URL. */
process.env.DATABASE_URL ??= "postgresql://unused";
process.env.DISABLE_SCHEDULER = "1";
