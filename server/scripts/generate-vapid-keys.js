// Prints a fresh VAPID key pair as .env lines. Keep the private key secret:
// put it in server/.env (git-ignored) or your host's secret settings, never in git.
import webpush from 'web-push';
const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log('VAPID_SUBJECT=mailto:you@example.com');
