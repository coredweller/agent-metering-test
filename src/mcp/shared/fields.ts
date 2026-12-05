/** Field schemas shared by several tools. Every amount is an exact decimal token string (D1, D9). */
import * as z from 'zod';

export const tokens = (description: string) => z.string().describe(`${description}. Exact decimal tokens, as a string`);

export const createdAt = z.string().describe('When it was recorded (UTC, ISO-8601)');

export const accountIdInput = z.string().describe('The account, e.g. "acme". Case-sensitive');

/** Balance fields returned by every tool that reports a balance. */
export const balanceAfter = {
  balance: tokens('Balance after this call; negative when overdrawn'),
  overdrawn: z.boolean().describe('True when the balance is below zero (usage is still recorded)'),
};
