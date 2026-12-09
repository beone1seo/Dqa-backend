/**
 * Creates the initial Admin account, or promotes / demotes an existing account.
 * No credentials live in the source code: they come from environment variables or are typed in
 * when the script asks for them (the password is never echoed, logged or stored in plain text).
 *
 *   Create (interactive):   npm run admin:create
 *   Create (non-interactive, e.g. on the server):
 *       ADMIN_EMAIL=... ADMIN_PHONE=01XXXXXXXXX ADMIN_FIRST_NAME=... ADMIN_SECOND_NAME=... \
 *       ADMIN_THIRD_NAME=... ADMIN_PASSWORD=... npm run admin:create
 *   Promote an existing, verified account:   npm run admin:create -- --promote someone@example.com
 *   Remove the admin role from an account:   npm run admin:create -- --demote someone@example.com
 *
 * Production (compiled):  node dist/scripts/create-admin.js [--promote|--demote email]
 *
 * Uses the same MONGO_URI and rules (name, email, Egyptian phone, password strength) as the API.
 * After use, remove ADMIN_PASSWORD from the environment / shell history.
 */
import bcrypt from 'bcryptjs';
import { createInterface } from 'node:readline';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import {
  emailError,
  nameError,
  normalizeEgyptianPhone,
  normalizeEmail,
  normalizeName,
  passwordError,
  toAsciiDigits,
} from '../modules/auth/auth.rules.js';
import { UserModel } from '../modules/users/user.model.js';

const BCRYPT_ROUNDS = 12;

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Mask the typed characters.
      const output = rl as unknown as { _writeToOutput?: (s: string) => void };
      rl.question(question, (answer) => {
        rl.close();
        process.stdout.write('\n');
        resolve(answer);
      });
      output._writeToOutput = (s: string) => {
        if (s.includes(question)) process.stdout.write(question);
        else process.stdout.write('*');
      };
      return;
    }
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function value(envName: string, prompt: string, hidden = false): Promise<string> {
  const fromEnv = process.env[envName]?.trim();
  if (fromEnv) return fromEnv;
  if (!process.stdin.isTTY) throw new Error(`${envName} is not set and no terminal is available to ask for it.`);
  return (await ask(prompt, hidden)).trim();
}

function fail(message: string): never {
  throw new Error(message);
}

/** One of the three names, validated with the same rules as registration. */
async function nameValue(envName: string, prompt: string): Promise<string> {
  const name = normalizeName(await value(envName, prompt));
  const problem = nameError(name);
  if (problem) fail(`${envName}: ${problem}`);
  return name;
}

async function setRole(emailArg: string | undefined, role: 'admin' | 'user') {
  const email = normalizeEmail(emailArg ?? '');
  if (emailError(email)) fail('Give a valid email address after --promote / --demote.');
  const user = await UserModel.findOne({ email });
  if (!user) fail('No account uses this email.');
  if (role === 'admin' && !user.isEmailVerified) fail('The account email is not verified yet; verify it first, then promote it.');
  if (role === 'user' && user.role === 'admin' && (await UserModel.countDocuments({ role: 'admin' })) <= 1) {
    fail('This is the last admin account; create or promote another admin first.');
  }
  await UserModel.updateOne({ _id: user._id }, { $set: { role } });
  console.log(role === 'admin' ? 'The account is now an admin.' : 'The admin role was removed from the account.');
}

async function createAdmin() {
  const email = normalizeEmail(await value('ADMIN_EMAIL', 'Admin email: '));
  const emailProblem = emailError(email);
  if (emailProblem) fail(`Email: ${emailProblem}`);

  const existing = await UserModel.findOne({ email });
  if (existing) {
    if (existing.role === 'admin') {
      console.log('An admin account with this email already exists. Nothing to do.');
      return;
    }
    fail('An account with this email already exists. Use --promote <email> to make it an admin.');
  }

  const firstName = await nameValue('ADMIN_FIRST_NAME', 'First name: ');
  const secondName = await nameValue('ADMIN_SECOND_NAME', 'Second name: ');
  const thirdName = await nameValue('ADMIN_THIRD_NAME', 'Third name: ');

  const phone = normalizeEgyptianPhone(toAsciiDigits(await value('ADMIN_PHONE', 'Egyptian mobile number (01XXXXXXXXX): ')));
  if (!phone) fail('ADMIN_PHONE: enter a valid Egyptian mobile number.');
  if (await UserModel.exists({ phone })) fail('This phone number is already used by another account.');

  const password = await value('ADMIN_PASSWORD', 'Password (hidden): ', true);
  const passwordProblem = passwordError(password);
  if (passwordProblem) fail(`Password: ${passwordProblem}`);
  if (!process.env.ADMIN_PASSWORD) {
    const confirm = await ask('Confirm password (hidden): ', true);
    if (confirm !== password) fail('The passwords do not match.');
  }

  const now = new Date();
  await UserModel.create({
    firstName,
    secondName,
    thirdName,
    email,
    phone,
    passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
    isEmailVerified: true,
    emailVerifiedAt: now,
    passwordChangedAt: now,
    role: 'admin',
  });
  console.log('Admin account created. Sign in on the website with this email to open the Admin Dashboard.');
}

async function main() {
  const [flag, emailArg] = process.argv.slice(2);
  await connectDatabase();
  try {
    if (flag === '--promote') await setRole(emailArg, 'admin');
    else if (flag === '--demote') await setRole(emailArg, 'user');
    else if (flag) fail(`Unknown option ${flag}. Use --promote <email>, --demote <email> or no option.`);
    else await createAdmin();
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(`Admin setup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
