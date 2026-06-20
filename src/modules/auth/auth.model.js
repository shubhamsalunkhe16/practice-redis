const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

/**
 * WHY schema validation at the Mongoose level?
 *
 * Zod validates the HTTP request body (untrusted input from the client).
 * Mongoose validates the data shape before it hits MongoDB (last line of defense).
 *
 * Double validation = defense in depth. If a service method is called from
 * a job queue (no HTTP layer), Mongoose still catches bad data.
 */

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 50,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: true,
      minlength: 6,
      select: false,
      // select: false → password is EXCLUDED from queries by default
      // You must explicitly do: User.findById(id).select('+password')
      // This prevents accidentally leaking passwords in API responses
    },
    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
    },
  },
  {
    timestamps: true,
    // Adds createdAt and updatedAt fields automatically
    // WHY? Audit trail. Know when users registered, last profile update.
  }
);

/**
 * PRE-SAVE HOOK — Hash password before saving
 *
 * WHY a pre-save hook instead of hashing in the controller?
 * 1. Guarantee — password is ALWAYS hashed, regardless of where save() is called
 * 2. DRY — hash logic in one place (not in register, change-password, admin-create, etc.)
 * 3. The isModified check prevents re-hashing an already-hashed password on other updates
 *
 * bcrypt.genSalt(10) → 10 salt rounds = 2^10 iterations = ~100ms to hash
 * This is intentionally slow (see notes/03-auth-sessions-deep-dive.md)
 */
userSchema.pre("save", async function () {
  // Mongoose 9: async hooks don't take next(). Just return or throw.
  // Mongoose 7 and below used: async function(next) { ... next(); }
  if (!this.isModified("password")) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

/**
 * INSTANCE METHOD — Compare password
 *
 * WHY an instance method?
 * Encapsulates the comparison logic with the model. Any code that has a user
 * document can call user.comparePassword() without importing bcrypt.
 */
userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

/**
 * toJSON transform — Remove sensitive fields from API responses
 *
 * WHY?
 * Even with select: false on password, there are edge cases where it could leak
 * (explicit .select('+password') for login, then accidentally sending the whole doc).
 * This transform is the safety net — password and __v NEVER appear in JSON output.
 */
userSchema.set("toJSON", {
  transform: (doc, ret) => {
    delete ret.password;
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model("User", userSchema);
