import _db from "../../../lib/utils/db";
import AdminModel from "../../../../models/Admin.model";
import {
  requireAdmin,
  createAdminSessionToken,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  hashPassword,
  verifyPassword,
  getClientIp,
  checkLoginRateLimit,
  recordFailedLogin,
  clearFailedLogins,
} from "../../../lib/utils/auth";

// Establish MongoDB connection
_db();

// GET: Fetch authenticated admin profile (also used to verify active session)
export async function GET(request) {
  const unauthorized = await requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const admin = await AdminModel.findOne().lean();

    if (!admin) {
      return new Response(JSON.stringify({ error: "No admin found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const { password, ...adminWithoutPassword } = admin;
    return new Response(JSON.stringify(adminWithoutPassword), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Error fetching admin:", error);
    return new Response(JSON.stringify({ error: "Failed to fetch admin profile" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

// PUT: Update admin profile or change password (requires authenticated admin session)
export async function PUT(request) {
  const unauthorized = await requireAdmin(request);
  if (unauthorized) return unauthorized;

  try {
    const data = await request.json();
    const { action } = data;

    const admin = await AdminModel.findOne();
    if (!admin) {
      return new Response(JSON.stringify({ error: "No admin found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (action === "updateProfile") {
      const { name, email } = data;
      if (name !== undefined) admin.name = name;
      if (email !== undefined) admin.email = email;
      await admin.save();

      const { password, ...adminWithoutPassword } = admin.toObject();
      return new Response(
        JSON.stringify({ message: "Profile updated successfully", data: adminWithoutPassword }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (action === "changePassword") {
      const { currentPassword, newPassword } = data;

      const { valid } = await verifyPassword(currentPassword, admin.password);
      if (!valid) {
        return new Response(
          JSON.stringify({
            error: "Incorrect Password",
            description: "The current password you entered is wrong.",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }

      if (typeof newPassword !== "string" || newPassword.length < 6) {
        return new Response(
          JSON.stringify({
            error: "Password Too Short",
            description: "New password must be at least 6 characters.",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }

      admin.password = await hashPassword(newPassword);
      await admin.save();

      return new Response(
        JSON.stringify({ message: "Password changed successfully" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(JSON.stringify({ error: "Invalid action" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error updating admin:", error);
    return new Response(JSON.stringify({ error: "Failed to update admin profile" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

// POST: Login - verify credentials and issue signed HttpOnly session cookie
export async function POST(request) {
  try {
    const clientIp = getClientIp(request);
    const rateLimit = checkLoginRateLimit(clientIp);
    if (!rateLimit.allowed) {
      return new Response(
        JSON.stringify({
          success: false,
          message: "Too many login attempts. Please try again later.",
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }

    const { email, password } = await request.json();

    if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
      recordFailedLogin(clientIp);
      return new Response(
        JSON.stringify({ success: false, message: "Invalid email or password" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }

    const admin = await AdminModel.findOne();
    if (!admin) {
      recordFailedLogin(clientIp);
      return new Response(
        JSON.stringify({ success: false, message: "Invalid email or password" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }

    const emailMatches = email.trim().toLowerCase() === String(admin.email).trim().toLowerCase();
    const { valid: passwordMatches, needsRehash } = await verifyPassword(password, admin.password);

    if (emailMatches && passwordMatches) {
      clearFailedLogins(clientIp);

      // Transparently upgrade legacy plaintext password to bcrypt hash on successful login
      if (needsRehash) {
        admin.password = await hashPassword(password);
        await admin.save();
      }

      const token = createAdminSessionToken(admin);
      return new Response(
        JSON.stringify({ success: true, message: "Login successful" }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": buildSessionCookieHeader(token),
            "Cache-Control": "no-store",
          },
        }
      );
    }

    recordFailedLogin(clientIp);
    return new Response(
      JSON.stringify({ success: false, message: "Invalid email or password" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Error during login:", error);
    return new Response(JSON.stringify({ error: "Login failed" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

// DELETE: Logout - clear admin session cookie
export async function DELETE() {
  return new Response(
    JSON.stringify({ success: true, message: "Logged out successfully" }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Set-Cookie": buildClearSessionCookieHeader(),
        "Cache-Control": "no-store",
      },
    }
  );
}
