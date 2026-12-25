import express from 'express'
import { clerk } from '../lib/clerk.js'
import prisma from '../lib/prisma.js'
import crypto from 'crypto'
import { requireAuth } from '../lib/requireAuth.js'

const router = express.Router()
router.use(requireAuth)

const OTP_MAX_ATTEMPTS = 5
const OTP_MAX_PER_HOUR = 5
const OTP_RESEND_WAIT_MS = 60 * 1000

// Clean up expired OTPs every 5 minutes
// Only run in non-serverless environments (local development)
if (typeof process !== 'undefined' && process.env.VERCEL !== '1' && !process.env.VERCEL_ENV) {
  setInterval(async () => {
    try {
      const now = new Date()
      await prisma.otpCode.deleteMany({
        where: {
          createdAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) },
        },
      })
    } catch (error) {
      console.error('[Login For Other] Error cleaning up expired OTPs:', error)
    }
  }, 5 * 60 * 1000)
}

/**
 * Generate 6-digit OTP
 */
function generateOTP() {
  return crypto.randomInt(100000, 1000000).toString()
}

/**
 * Send OTP email using Gmail SMTP (free, no domain required)
 * Requires Gmail App Password - see: https://support.google.com/accounts/answer/185833
 */
async function sendOTPEmail(email, otp) {
  const gmailUser = process.env.GMAIL_USER
  const gmailPassword = process.env.GMAIL_APP_PASSWORD

  // Try Gmail SMTP first (free, no domain required)
  console.log('[OTP EMAIL] Checking Gmail SMTP configuration:', {
    hasGmailUser: !!gmailUser,
    hasGmailPassword: !!gmailPassword,
  })

  if (gmailUser && gmailPassword) {
    try {
      console.log('[OTP EMAIL] Attempting to send via Gmail SMTP...')
      const nodemailer = await import('nodemailer')

      const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
          user: gmailUser,
          pass: gmailPassword,
        },
      })

      const mailOptions = {
        from: `"Period Partner" <${gmailUser}>`,
        to: email,
        subject: 'Your Period Partner Verification Code',
        html: `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
          </head>
          <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
            <table role="presentation" style="width: 100%; border-collapse: collapse; background-color: #f5f5f5;">
              <tr>
                <td align="center" style="padding: 40px 20px;">
                  <table role="presentation" style="width: 100%; max-width: 600px; border-collapse: collapse; background-color: #ffffff; border-radius: 12px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
                    <!-- Header -->
                    <tr>
                      <td style="padding: 40px 40px 30px; text-align: center; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 12px 12px 0 0;">
                        <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600; letter-spacing: -0.5px;">Period Partner</h1>
                        <p style="margin: 8px 0 0; color: rgba(255,255,255,0.9); font-size: 14px;">Your trusted period tracking companion</p>
                      </td>
                    </tr>
                    
                    <!-- Content -->
                    <tr>
                      <td style="padding: 40px 40px 30px;">
                        <h2 style="margin: 0 0 16px; color: #1a1a1a; font-size: 24px; font-weight: 600;">Verification Code</h2>
                        <p style="margin: 0 0 24px; color: #666666; font-size: 16px; line-height: 1.5;">Hello,</p>
                        <p style="margin: 0 0 32px; color: #666666; font-size: 16px; line-height: 1.5;">Someone is requesting to access a Period Partner account associated with this email address. Use the verification code below to complete the login:</p>
                        
                        <!-- OTP Code Box -->
                        <table role="presentation" style="width: 100%; border-collapse: collapse; margin: 32px 0;">
                          <tr>
                            <td align="center" style="padding: 0;">
                              <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 12px; padding: 32px; text-align: center; box-shadow: 0 4px 12px rgba(102, 126, 234, 0.3);">
                                <div style="color: #ffffff; font-size: 36px; font-weight: 700; letter-spacing: 8px; font-family: 'Courier New', monospace; margin: 0;">${otp}</div>
                              </div>
                            </td>
                          </tr>
                        </table>
                        
                        <p style="margin: 32px 0 0; color: #999999; font-size: 14px; line-height: 1.5;">⏰ This code will expire in <strong style="color: #667eea;">10 minutes</strong>.</p>
                        <p style="margin: 16px 0 0; color: #999999; font-size: 14px; line-height: 1.5;">🔒 If you didn't request this code, please ignore this email. Your account remains secure.</p>
                      </td>
                    </tr>
                    
                    <!-- Footer -->
                    <tr>
                      <td style="padding: 30px 40px; background-color: #f9f9f9; border-radius: 0 0 12px 12px; border-top: 1px solid #eeeeee;">
                        <p style="margin: 0 0 8px; color: #999999; font-size: 12px; text-align: center;">This email was sent by Period Partner</p>
                        <p style="margin: 0; color: #cccccc; font-size: 11px; text-align: center;">© ${new Date().getFullYear()} Period Partner. All rights reserved.</p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </body>
          </html>
        `,
        text: `Period Partner - Verification Code

Hello,

Someone is requesting to access a Period Partner account associated with this email address. Use the verification code below to complete the login:

${otp}

⏰ This code will expire in 10 minutes.

🔒 If you didn't request this code, please ignore this email. Your account remains secure.

---
© ${new Date().getFullYear()} Period Partner. All rights reserved.`,
      }

      const info = await transporter.sendMail(mailOptions)

      console.log('[OTP EMAIL] ✅ Sent successfully via Gmail SMTP. Message ID:', info.messageId)
      return
    } catch (error) {
      console.error('[OTP EMAIL] Gmail SMTP error:', error)
      console.error('[OTP EMAIL] Error details:', {
        message: error?.message,
        code: error?.code,
      })
      // Fall through to other methods
    }
  } else {
    console.log('[OTP EMAIL] ⚠️  Gmail SMTP not configured')
  }

  // Legacy: EmailJS (only works in browser, not server-side)
  const emailjsServiceId = process.env.EMAILJS_SERVICE_ID
  const emailjsTemplateId = process.env.EMAILJS_TEMPLATE_ID
  const emailjsPublicKey = process.env.EMAILJS_PUBLIC_KEY

  console.log('[OTP EMAIL] Checking EmailJS configuration (browser-only, will skip):', {
    hasServiceId: !!emailjsServiceId,
    hasTemplateId: !!emailjsTemplateId,
    hasPublicKey: !!emailjsPublicKey,
  })

  if (emailjsServiceId && emailjsTemplateId && emailjsPublicKey) {
    try {
      console.log('[OTP EMAIL] Attempting to send via EmailJS...')
      // EmailJS uses fetch API for Node.js
      const emailjsUrl = `https://api.emailjs.com/api/v1.0/email/send`

      const requestBody = {
        service_id: emailjsServiceId,
        template_id: emailjsTemplateId,
        user_id: emailjsPublicKey,
        template_params: {
          to_email: email,
          otp_code: otp,
          message: `Your verification code is: ${otp}. This code expires in 10 minutes.`,
        },
      }

      console.log('[OTP EMAIL] EmailJS request:', {
        service_id: emailjsServiceId,
        template_id: emailjsTemplateId,
        user_id: emailjsPublicKey ? emailjsPublicKey.substring(0, 10) + '...' : 'missing',
        to_email: email,
      })

      const response = await fetch(emailjsUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      })

      // Get response text first to handle non-JSON responses
      const responseText = await response.text()
      console.log('[OTP EMAIL] EmailJS raw response:', {
        status: response.status,
        statusText: response.statusText,
        contentType: response.headers.get('content-type'),
        responseText: responseText.substring(0, 500), // First 500 chars
      })

      let result
      try {
        result = JSON.parse(responseText)
      } catch (parseError) {
        // If response is not JSON, it might be HTML error page or plain text
        console.error('[OTP EMAIL] Failed to parse EmailJS response as JSON:', parseError)
        throw new Error(`EmailJS returned non-JSON response: ${responseText.substring(0, 200)}`)
      }

      console.log('[OTP EMAIL] EmailJS parsed response:', result)

      if (!response.ok) {
        throw new Error(result.text || result.message || result.error || 'EmailJS API error')
      }

      // EmailJS returns 200 OK with status "success" or "error" in the response
      if (result.status === 'error' || result.text === 'error') {
        throw new Error(result.text || result.message || 'EmailJS returned error status')
      }

      console.log('[OTP EMAIL] ✅ Sent successfully via EmailJS')
      return
    } catch (error) {
      console.error('[OTP EMAIL] EmailJS error:', error)
      console.error('[OTP EMAIL] Error details:', {
        message: error?.message,
        stack: error?.stack,
      })
      // Fall through to Resend or console log
    }
  } else {
    console.log('[OTP EMAIL] ⚠️  EmailJS not configured - missing credentials:', {
      hasServiceId: !!emailjsServiceId,
      hasTemplateId: !!emailjsTemplateId,
      hasPublicKey: !!emailjsPublicKey,
      serviceIdValue: emailjsServiceId ? emailjsServiceId.substring(0, 10) + '...' : 'missing',
      templateIdValue: emailjsTemplateId ? emailjsTemplateId.substring(0, 10) + '...' : 'missing',
      publicKeyValue: emailjsPublicKey ? emailjsPublicKey.substring(0, 10) + '...' : 'missing',
    })
  }

  // Fallback to Resend ONLY if EmailJS is not configured
  // (Don't try Resend if EmailJS credentials exist but failed)
  if (!emailjsServiceId || !emailjsTemplateId || !emailjsPublicKey) {
    console.log('[OTP EMAIL] EmailJS not fully configured, trying Resend fallback...')
    const resendApiKey = process.env.RESEND_API_KEY

    if (resendApiKey && !resendApiKey.includes('xxxxxxxx') && resendApiKey !== 're_xxxxxxxxxxxxxxxxxxxxx') {
      try {
        const { Resend } = await import('resend')
        const resend = new Resend(resendApiKey)
        const fromEmail = process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev'

        const result = await resend.emails.send({
          from: fromEmail,
          to: email,
          subject: 'Login Verification Code - Period Tracker',
          html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
            <h2 style="color: #333;">Login Verification Code</h2>
            <p>Your verification code for "Login for Someone Else" is:</p>
            <div style="background-color: #f4f4f4; padding: 20px; text-align: center; margin: 20px 0; border-radius: 5px;">
              <h1 style="color: #0066cc; font-size: 32px; margin: 0; letter-spacing: 5px;">${otp}</h1>
            </div>
            <p style="color: #666; font-size: 14px;">This code expires in 10 minutes.</p>
            <p style="color: #666; font-size: 14px;">If you didn't request this code, please ignore this email.</p>
          </div>
        `,
          text: `Your verification code is: ${otp}\n\nThis code expires in 10 minutes.\n\nIf you didn't request this, please ignore this email.`,
        })

        if (result.error) {
          if (result.error.statusCode === 403) {
            console.error('[OTP EMAIL] ⚠️  Resend requires domain verification')
          }
          throw new Error(`Resend API error: ${result.error.message}`)
        }

        if (result.data) {
          console.log('[OTP EMAIL] ✅ Sent successfully via Resend. Email ID:', result.data.id)
          return
        }
      } catch (error) {
        console.error('[OTP EMAIL] Resend error:', error)
        // Fall through to console log
      }
    }
  } else {
    console.log('[OTP EMAIL] Skipping Resend - EmailJS is configured (even if it failed)')
  }

  // If both fail, log to console (for development/testing)
  console.log('='.repeat(80))
  console.log('[OTP EMAIL - NOT SENT - Email service not configured]')
  console.log(`To: ${email}`)
  console.log(`Subject: Login Verification Code - Period Tracker`)
  if (process.env.NODE_ENV === 'development') console.log(`Your verification code is: ${otp}`)
  console.log(`This code expires in 10 minutes.`)
  console.log('='.repeat(80))
  console.log('⚠️  To enable email sending, configure Gmail SMTP (recommended - free, no domain needed):')
  console.log('   1. Enable 2-Step Verification on your Google Account')
  console.log('   2. Generate App Password: https://myaccount.google.com/apppasswords')
  console.log('   3. Add to Vercel: GMAIL_USER and GMAIL_APP_PASSWORD')
}

/**
 * POST /api/login-for-other/verify-credentials
 * Is there an account with this email that can be shared?
 */
router.post('/verify-credentials', async (req, res) => {
  try {
    const { email } = req.body
    if (!email) {
      return res.status(400).json({ error: 'Email is required' })
    }

    const normalizedEmail = String(email).toLowerCase().trim()
    const selfUser = await prisma.user.findUnique({ where: { email: normalizedEmail } })

    if (!selfUser || selfUser.userType !== 'SELF') {
      return res.status(404).json({
        success: false,
        error: 'No account found with this email address. The person must create an account first using "Login for Yourself".',
      })
    }

    return res.json({ success: true, email: normalizedEmail })
  } catch (error) {
    console.error('[Login For Other] Verify credentials error:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * POST /api/login-for-other/send-otp
 * Send OTP to the email address
 */
router.post('/send-otp', async (req, res) => {
  try {
    const { email } = req.body

    if (!email) {
      return res.status(400).json({ error: 'Email is required' })
    }

    const normalizedEmail = email.toLowerCase().trim()

    // CRITICAL: Find the SELF user (the person whose data will be viewed)
    // Only SELF users can be viewed by OTHER users
    let selfUser = null
    try {
      selfUser = await prisma.user.findUnique({
        where: { email: normalizedEmail },
      })

      if (selfUser) {
        // STRICT: Only explicitly typed SELF accounts can be viewed
        // Reject null userType and OTHER accounts
        if (!selfUser.userType || selfUser.userType === 'OTHER') {
          const errorMsg = !selfUser.userType
            ? 'Account type not set. Only verified SELF accounts can be viewed.'
            : 'This is a viewer account. Only SELF accounts can be viewed.'
          return res.status(400).json({ error: errorMsg })
        }
      }
    } catch (dbError) {
      console.error('[Login For Other] Database query error:', dbError)
      return res.status(500).json({
        error: 'Database error while checking user',
        details: dbError.message,
      })
    }

    if (!selfUser) {
      return res.status(404).json({
        error: 'No account found with this email address. The person must create an account first using "Login for Yourself".',
      })
    }

    // Verify user exists in Clerk (for email sending)
    let clerkUser = null
    try {
      if (!selfUser.clerkId) {
        console.log('[Login For Other] SELF user missing clerkId, attempting lookup by email')
        const users = await clerk.users.getUserList({ emailAddress: [normalizedEmail], limit: 1 })
        const found = Array.isArray(users) ? users[0] : users?.data?.[0]
        if (!found) {
          console.warn('[Login For Other] Clerk lookup by email returned no results; continuing with email-only flow')
        }
        if (found?.id) {
          clerkUser = await clerk.users.getUser(found.id)
          await prisma.user.update({
            where: { id: selfUser.id },
            data: { clerkId: found.id },
          }).catch((updateError) => {
            console.warn('[Login For Other] Unable to persist Clerk ID on user:', updateError?.message)
          })
        }
      } else {
        clerkUser = await clerk.users.getUser(selfUser.clerkId)
      }
    } catch (clerkError) {
      console.error('[Login For Other] Clerk user lookup failed:', {
        message: clerkError?.message,
        status: clerkError?.status,
        errors: clerkError?.errors,
      })
      clerkUser = null
    }

    if (!clerkUser) {
      console.warn('[Login For Other] Proceeding without Clerk confirmation; using stored email for OTP delivery')
    }

    // Generate OTP
    const otp = generateOTP()
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000) // 10 minutes from now

    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
    await prisma.otpCode.deleteMany({
      where: { email: normalizedEmail, createdAt: { lt: hourAgo } },
    })

    const recent = await prisma.otpCode.findMany({
      where: { email: normalizedEmail },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    if (recent.length >= OTP_MAX_PER_HOUR) {
      return res.status(429).json({ error: 'Too many codes requested. Please try again in an hour.' })
    }
    if (recent[0] && Date.now() - recent[0].createdAt.getTime() < OTP_RESEND_WAIT_MS) {
      return res.status(429).json({ error: 'Please wait a minute before asking for another code.' })
    }

    await prisma.otpCode.updateMany({
      where: { email: normalizedEmail, verified: false },
      data: { expiresAt: new Date() },
    })

    // Store OTP in database - linked to the SELF user
    await prisma.otpCode.create({
      data: {
        email: normalizedEmail, // SELF user's email
        userId: selfUser.id, // SELF user's ID
        otp,
        expiresAt,
        verified: false,
      },
    })

    // Send OTP via email to the SELF user's email
    try {
      await sendOTPEmail(selfUser.email, otp)
    } catch (emailError) {
      console.error('[Login For Other] Email sending error:', emailError)
      // Continue anyway - OTP is still created
    }

    res.json({
      success: true,
      message: 'OTP has been sent to the email address',
      expiresIn: 600, // 10 minutes in seconds
    })
  } catch (error) {
    console.error('[Login For Other] Send OTP error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * POST /api/login-for-other/verify-otp
 * Verify OTP and create a session for the user
 */
router.post('/verify-otp', async (req, res) => {
  try {
    const { email, otp } = req.body

    if (!email || !otp) {
      return res.status(400).json({ error: 'Email and OTP are required' })
    }

    const normalizedEmail = email.toLowerCase().trim()
    console.log('[Login For Other] Searching for OTP with email:', normalizedEmail)

    // Find the OTP record in database
    const otpData = await prisma.otpCode.findFirst({
      where: {
        email: normalizedEmail,
        verified: false,
      },
      orderBy: {
        createdAt: 'desc',
      },
      include: {
        user: true,
      },
    })

    if (!otpData) {
      return res.status(400).json({ error: 'Invalid or expired OTP. Please request a new one.' })
    }

    // Check if OTP has expired
    if (new Date() > otpData.expiresAt) {
      return res.status(400).json({ error: 'OTP has expired. Please request a new one.' })
    }

    // While a code is unverified, tempToken holds the number of guesses used.
    const attempts = Number(otpData.tempToken?.split(':')[1] || 0)
    if (attempts >= OTP_MAX_ATTEMPTS) {
      return res.status(429).json({ error: 'Too many wrong attempts. Please request a new code.' })
    }

    // Claim this guess before comparing, so parallel requests cannot share it.
    const claimed = await prisma.otpCode.updateMany({
      where: { id: otpData.id, tempToken: otpData.tempToken },
      data: { tempToken: `attempts:${attempts + 1}` },
    })
    if (claimed.count !== 1) {
      return res.status(429).json({ error: 'Please try that code again.' })
    }

    if (otpData.otp !== otp) {
      return res.status(400).json({ error: 'Invalid OTP code. Please try again.' })
    }

    // Get the SELF user (the person whose data will be viewed)
    const selfUser = otpData.user
    if (!selfUser) {
      return res.status(404).json({ error: 'User not found in database' })
    }

    // STRICT: Verify this is explicitly a SELF user
    // Reject null userType and OTHER accounts
    if (!selfUser.userType || selfUser.userType !== 'SELF') {
      const errorMsg = !selfUser.userType
        ? 'Account type not set. Only verified SELF accounts can be viewed.'
        : 'Invalid account type. Only SELF accounts can be viewed.'
      return res.status(400).json({ error: errorMsg })
    }

    if (!selfUser.clerkId) {
      return res.status(404).json({ error: 'User account incomplete' })
    }

    // Get user from Clerk for email verification
    let clerkUser
    try {
      clerkUser = await clerk.users.getUser(selfUser.clerkId)
    } catch (userError) {
      console.error('[Login For Other] Error getting user from Clerk:', userError)
      return res.status(404).json({ error: 'User not found in Clerk' })
    }

    if (!clerkUser) {
      return res.status(404).json({ error: 'User not found' })
    }

    // Generate a temporary token
    const tempToken = crypto.randomBytes(32).toString('hex')
    const tokenExpiresAt = new Date(Date.now() + 15 * 60 * 1000) // 15 minutes

    // Update OTP record with verification and temp token
    await prisma.otpCode.update({
      where: { id: otpData.id },
      data: {
        verified: true,
        tempToken,
        tempTokenExpiresAt: tokenExpiresAt,
      },
    })

    // Clean up old verified OTPs (older than 1 hour)
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000)
    await prisma.otpCode.deleteMany({
      where: {
        verified: true,
        createdAt: {
          lt: oneHourAgo,
        },
      },
    })

    // Return SELF user info and temp token for complete-login
    res.json({
      success: true,
      message: 'OTP verified successfully. You can now access the account.',
      selfUser: {
        id: selfUser.id,
        email: selfUser.email,
        name: selfUser.name,
      },
      tempToken, // Frontend will use this in complete-login to create OTHER user
      expiresAt: tokenExpiresAt,
    })
  } catch (error) {
    console.error('[Login For Other] Verify OTP error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * POST /api/login-for-other/complete-login
 * Complete the login process using the temporary token
 */
router.post('/complete-login', async (req, res) => {
  try {
    const { email, tempToken } = req.body

    if (!email || !tempToken) {
      return res.status(400).json({ error: 'Email and token are required' })
    }

    const normalizedEmail = email.toLowerCase().trim()

    // Verify temporary token from database
    const otpData = await prisma.otpCode.findFirst({
      where: {
        email: normalizedEmail,
        tempToken,
        verified: true,
      },
      include: {
        user: true,
      },
    })

    if (!otpData) {
      return res.status(400).json({ error: 'Invalid or expired token' })
    }

    // Check if token has expired
    if (!otpData.tempTokenExpiresAt || new Date() > otpData.tempTokenExpiresAt) {
      await prisma.otpCode.delete({
        where: { id: otpData.id },
      })
      return res.status(400).json({ error: 'Token has expired. Please verify OTP again.' })
    }

    // Get the SELF user (whose data will be viewed)
    const selfUser = otpData.user
    if (!selfUser) {
      return res.status(404).json({ error: 'Self user not found' })
    }

    // STRICT: Verify this is explicitly a SELF user
    if (!selfUser.userType || selfUser.userType !== 'SELF') {
      const errorMsg = !selfUser.userType
        ? 'Account type not set. Only verified SELF accounts can be viewed.'
        : 'Invalid account type. Only SELF accounts can be viewed.'
      return res.status(400).json({ error: errorMsg })
    }

    const viewerClerkId = req.user.clerkId

    // STRICT ENFORCEMENT: Check if viewer Clerk ID already has ANY account
    let otherUser = null
    console.log('[Login For Other] Resolving viewer account:', {
      viewerClerkId,
      viewedUserId: selfUser.id,
    })

    if (viewerClerkId) {
      const existingUser = await prisma.user.findUnique({
        where: { clerkId: viewerClerkId },
        include: {
          viewedUser: true,
        }
      })

      if (existingUser) {
        // RULE: One Clerk ID can only have ONE account type
        if (existingUser.userType === 'SELF') {
          return res.status(409).json({
            error: 'You already have a SELF account. Cannot create OTHER account.',
            message: 'One account can only be SELF or OTHER, not both. Please log out and choose which type you want.',
          })
        }

        // RULE: One OTHER account can only view ONE SELF account
        if (existingUser.userType === 'OTHER' && existingUser.viewedUserId !== selfUser.id) {
          return res.status(409).json({
            error: 'You are already viewing another account.',
            message: `You are currently viewing ${existingUser.viewedUser?.email}. One account can only view one person.`,
            currentlyViewing: {
              email: existingUser.viewedUser?.email,
              name: existingUser.viewedUser?.name,
            }
          })
        }

        // User already viewing this exact SELF account - return existing record
        if (existingUser.userType === 'OTHER' && existingUser.viewedUserId === selfUser.id) {
          otherUser = existingUser
        }
      }
    }

    if (!otherUser) {
      const fullName = `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim()
      otherUser = await prisma.user.create({
        data: {
          email: req.user.email.toLowerCase(),
          clerkId: viewerClerkId,
          userType: 'OTHER',
          viewedUserId: selfUser.id,
          name: fullName || `Viewer for ${selfUser.email}`,
        },
      })
    }

    console.log('[Login For Other] Final OTHER user:', {
      id: otherUser.id,
      email: otherUser.email,
      clerkId: otherUser.clerkId,
      viewedUserId: otherUser.viewedUserId,
      userType: otherUser.userType,
    })

    // Clean up the OTP record
    await prisma.otpCode.delete({
      where: { id: otpData.id },
    })

    console.log('[Login For Other] ✅ Login completed successfully:', {
      otherUserId: otherUser.id,
      otherUserEmail: otherUser.email,
      otherUserClerkId: otherUser.clerkId,
      viewedUserId: selfUser.id,
      viewedUserEmail: selfUser.email,
    })

    res.json({
      success: true,
      message: 'Login completed successfully. You can now view the account data.',
      viewer: {
        id: otherUser.id,
        userType: 'OTHER',
        viewedUserId: selfUser.id,
        viewedUserEmail: selfUser.email,
      },
      selfUser: {
        id: selfUser.id,
        email: selfUser.email,
        name: selfUser.name,
      },
    })
  } catch (error) {
    console.error('[Login For Other] Complete login error:', error)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
