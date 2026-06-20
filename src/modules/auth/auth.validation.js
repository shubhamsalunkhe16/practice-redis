const { z } = require("zod");

/**
 * WHY Zod for validation?
 *
 * 1. Validates AND parses — strips unknown fields (prevents mass assignment attacks)
 * 2. Type-safe — each schema defines exactly what the request body should look like
 * 3. Great error messages — "Email must be a valid email" not "Validation failed"
 * 4. Composable — can extend schemas (.extend(), .merge(), .pick(), .omit())
 *
 * ALTERNATIVE: Joi (older, more verbose), express-validator (middleware-based),
 * ajv (JSON Schema — fast but worse DX). Zod is the modern standard.
 *
 * SECURITY NOTE: .strip() removes unknown fields.
 * Without this, an attacker could send { role: "admin" } and elevate privileges
 * if you spread req.body into your model. This is called "mass assignment".
 */

const registerSchema = z
  .object({
    name: z
      .string()
      .min(2, "Name must be at least 2 characters")
      .max(50, "Name must be at most 50 characters")
      .trim(),
    email: z.string().email("Invalid email address").toLowerCase().trim(),
    password: z
      .string()
      .min(6, "Password must be at least 6 characters")
      .max(100, "Password must be at most 100 characters"),
  })
  .strict();
// .strict() → throws error if extra fields are sent (vs .strip() which silently removes them)
// For registration, we want to be explicit about rejecting unknown fields

const loginSchema = z.object({
  email: z.string().email("Invalid email address").toLowerCase().trim(),
  password: z.string().min(1, "Password is required"),
});

module.exports = { registerSchema, loginSchema };
