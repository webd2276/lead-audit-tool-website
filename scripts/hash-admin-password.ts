/**
 * Generate an ADMIN_PASSWORD_HASH value for the private admin login.
 *
 *   npm run admin:hash -- "your strong password"
 *
 * Passing the password as an argument is recommended; if omitted you will be prompted.
 * The plaintext password is never written anywhere; only the scrypt hash is printed.
 */
import readline from 'node:readline';
import { hashPassword, validatePasswordStrength } from '../netlify/lib/password';

function prompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  let password = process.argv[2] || process.env.ADMIN_PASSWORD || '';
  if (!password) {
    password = await prompt('Enter the admin password (visible while typing; clear your terminal history afterwards): ');
  }
  if (!password) {
    console.error('No password provided. Usage: npm run admin:hash -- "your strong password"');
    process.exit(1);
  }
  const issue = validatePasswordStrength(password);
  if (issue) {
    console.error(`Password does not meet the minimum requirements: ${issue}`);
    console.error('Use at least 12 characters with three of: lowercase, uppercase, numbers, symbols.');
    process.exit(1);
  }
  const hash = await hashPassword(password);
  console.log('');
  console.log('Add this to your environment (.env.local locally, or Netlify environment variables):');
  console.log('');
  console.log(`ADMIN_PASSWORD_HASH=${hash}`);
  console.log('');
  console.log('Also set ADMIN_EMAIL to the address you will sign in with.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
