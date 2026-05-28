import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function main() {
  const count = await prisma.pushToken.count();
  console.log('Push Tokens:', count);
  const logs = await prisma.notificationLog.count();
  console.log('Notification Logs:', logs);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
