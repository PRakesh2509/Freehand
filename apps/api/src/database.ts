import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

type PrismaGlobal = typeof globalThis & { freehandPrisma?: PrismaClient };
const prismaGlobal = globalThis as PrismaGlobal;

export function getDatabase(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required.");
  if (!prismaGlobal.freehandPrisma) {
    prismaGlobal.freehandPrisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString, max: 1 })
    });
  }
  return prismaGlobal.freehandPrisma;
}
