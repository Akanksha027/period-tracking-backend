require('dotenv').config();

async function testEmail() {
  const emailjsUrl = `https://api.emailjs.com/api/v1.0/email/send`;
  const requestBody = {
    service_id: process.env.EMAILJS_SERVICE_ID,
    template_id: process.env.EMAILJS_TEMPLATE_ID,
    user_id: process.env.EMAILJS_PUBLIC_KEY,
    template_params: {
      to_email: 'chaudharyaryaveer006@gmail.com',
      otp_code: '123456',
      message: 'Test OTP message',
    },
  };

  console.log('Sending request to EmailJS:', requestBody);
  
  try {
    const response = await fetch(emailjsUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });
    
    const responseText = await response.text();
    console.log('Response Status:', response.status);
    console.log('Response Text:', responseText);
  } catch (err) {
    console.error('Error:', err);
  }
}

testEmail();
