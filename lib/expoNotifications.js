import { Expo } from 'expo-server-sdk';
import prisma from './prisma.js';

// Create a new Expo SDK client
// optionally providing an access token if you have enabled push security
const expo = new Expo({
  // accessToken: process.env.EXPO_ACCESS_TOKEN, // Optional
});

/**
 * Send push notifications to a list of tokens
 * @param {Array<{to: string, sound: string, title: string, body: string, data: Object}>} messages 
 */
export async function sendPushNotifications(messages) {
  // 1. Filter out invalid tokens
  const validMessages = messages.filter(message => {
    if (!Expo.isExpoPushToken(message.to)) {
      console.error(`Push token ${message.to} is not a valid Expo push token`);
      return false;
    }
    return true;
  });

  if (validMessages.length === 0) return [];

  // 2. Chunk the messages
  const chunks = expo.chunkPushNotifications(validMessages);
  const tickets = [];

  // 3. Send the chunks
  for (let chunk of chunks) {
    try {
      let ticketChunk = await expo.sendPushNotificationsAsync(chunk);
      console.log('Push notification tickets:', ticketChunk);
      tickets.push(...ticketChunk);
    } catch (error) {
      console.error('Error sending push notifications chunk:', error);
    }
  }

  // Optionally, you can process receipts later to clean up invalid tokens
  // but for now, we just return the tickets
  return tickets;
}

/**
 * Helper function to send a notification to a specific user and audience
 */
export async function sendNotificationToUser(userId, audience, category, title, body, data = {}) {
  try {
    // Find tokens for this user and audience
    let tokens = [];
    
    if (audience === 'SELF') {
      tokens = await prisma.pushToken.findMany({
        where: { userId, mode: 'SELF' }
      });
    } else if (audience === 'VIEWER') {
      tokens = await prisma.pushToken.findMany({
        where: { viewedUserId: userId, mode: 'OTHER' }
      });
    }

    if (tokens.length === 0) {
      console.log(`No tokens found for user ${userId} audience ${audience}`);
      return false;
    }

    const messages = tokens.map(token => ({
      to: token.expoPushToken,
      sound: 'default',
      title,
      body,
      data,
    }));

    await sendPushNotifications(messages);

    // Log the notification
    await prisma.notificationLog.create({
      data: {
        userId,
        audience,
        category,
        message: body,
        metadata: data,
        sentAt: new Date(),
      }
    });

    return true;
  } catch (error) {
    console.error(`Failed to send notification to user ${userId}:`, error);
    return false;
  }
}
