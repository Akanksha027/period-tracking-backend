require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const allOtps = await prisma.otpCode.findMany({
    orderBy: { createdAt: 'desc' },
    take: 10
  });
  console.log('All recent OTPs:', JSON.stringify(allOtps, null, 2));
}

main().catch(console.error).finally(() => prisma.$disconnect());
