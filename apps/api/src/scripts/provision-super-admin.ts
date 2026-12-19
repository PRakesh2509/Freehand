import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { getDatabase } from "../database.js";
import { hashPassword } from "../security.js";

dotenv.config({ path: fileURLToPath(new URL("../../../../.env", import.meta.url)) });

async function provisionSuperAdmin(): Promise<void> {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD;
  if (!email || !password || password.length < 12 || password.length > 128) {
    throw new Error("Set SUPER_ADMIN_EMAIL and a 12–128 character SUPER_ADMIN_PASSWORD in the local environment.");
  }

  const db = getDatabase();
  try {
    await db.$transaction(async (tx) => {
      const count = await tx.user.count({ where: { role: "SUPER_ADMIN", deletedAt: null } });
      if (count) throw new Error("A Super Admin already exists; provisioning is only allowed once.");
      const existing = await tx.user.findUnique({ where: { email } });
      if (existing) throw new Error("That email already belongs to an account. Use a new email for initial provisioning.");
      const user = await tx.user.create({
        data: { email, passwordHash: await hashPassword(password), role: "SUPER_ADMIN" }
      });
      const workspace = await tx.workspace.create({
        data: {
          name: "Personal",
          ownerId: user.id,
          members: { create: { userId: user.id, role: "OWNER" } }
        }
      });
      await tx.auditLog.create({
        data: { actorUserId: user.id, targetUserId: user.id, action: "admin.super_admin_provisioned" }
      });
      console.log(`Super Admin provisioned: ${user.email}; workspace ${workspace.id} created.`);
    });
  } finally {
    await db.$disconnect();
  }
}

provisionSuperAdmin().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Super Admin provisioning failed.");
  process.exitCode = 1;
});
