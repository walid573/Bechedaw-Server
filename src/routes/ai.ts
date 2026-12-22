import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../shared/middleware/error-handler.ts";
import { validate } from "../shared/middleware/validate.ts";
import { aiRateLimit } from "../shared/middleware/ai-rate-limit.ts";
import { handleAssistantRequest, type ConversationMessage } from "../services/ai.ts";
import { success } from "../shared/http/envelope.ts";

const router = Router();

/** Maximum length of a single user message. */
const MAX_MESSAGE_LENGTH = 1000;

/** Maximum number of previous conversation messages. */
const MAX_CONVERSATION_MESSAGES = 10;

const messageSchema = z.string().trim().min(1).max(MAX_MESSAGE_LENGTH);

const conversationMessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  })
  .strict();

const assistantRequestSchema = z
  .object({
    message: messageSchema,
    conversation: z
      .array(conversationMessageSchema)
      .max(MAX_CONVERSATION_MESSAGES)
      .optional(),
  })
  .strict();

/**
 * POST /api/v1/ai/assistant
 *
 * Public endpoint (no authentication required) by design: the existing frontend
 * assistant page calls it without credentials. Rate limiting is applied per IP.
 * The response envelope follows the existing convention:
 * { success: true, message, data: { answer, recommendedListings, disclaimer } }
 */
router.post(
  "/assistant",
  aiRateLimit,
  validate({ body: assistantRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.validatedBody as {
      message: string;
      conversation?: ConversationMessage[];
    };

    const result = await handleAssistantRequest(body);

    res.json(
      success(result, "Assistant response generated"),
    );
  }),
);

export default router;
