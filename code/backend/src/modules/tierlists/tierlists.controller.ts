import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiTags, ApiOperation, ApiResponse } from "@nestjs/swagger";
import type { z } from "zod";
import { CurrentUserId } from "../../common/auth/auth.decorators.js";
import { ApiZodResponse } from "../../common/openapi/zod-openapi.js";
import { RateLimit } from "../../common/rate-limit/rate-limit.decorators.js";
import { ZodValidationPipe } from "../../common/validation/zod-validation.pipe.js";
import { CreateTierListSchema, SaveTierListSchema, TierListParamsSchema, TierListListSchema, TierListSchema } from "./dto/tierlists.dto.js";
import { TierListsService } from "./tierlists.service.js";

const listParams = new ZodValidationPipe(TierListParamsSchema);
type ListParams = z.output<typeof TierListParamsSchema>;

@ApiTags("Tier lists")
@ApiBearerAuth()
@Controller("tier-lists")
export class TierListsController {
  constructor(private readonly tierLists: TierListsService) {}

  /** Your tier lists, drafts included. */
  @Get()
  @ApiOperation({ summary: "Your tier lists, drafts included" })
  @ApiZodResponse(200, TierListListSchema, "Tier lists")
  @ApiResponse({ status: 401, description: "Требуется вход" })
  listMine(@CurrentUserId() userId: string) {
    return this.tierLists.listMine(userId);
  }

  /** Created as a draft. */
  @Post()
  @RateLimit({ name: "tierlist-create", limit: 60, windowMs: 60 * 60_000 })
  @ApiOperation({ summary: "Start a tier list" })
  @ApiZodResponse(201, TierListSchema, "Created as a draft")
  @ApiResponse({ status: 400, description: "Invalid input" })
  @ApiResponse({ status: 401, description: "Требуется вход" })
  @ApiResponse({ status: 409, description: "Limit reached" })
  create(
    @CurrentUserId() userId: string,
    @Body(new ZodValidationPipe(CreateTierListSchema)) body: z.output<typeof CreateTierListSchema>,
  ) {
    return this.tierLists.create(userId, body);
  }

  /** Its owner always sees it. Others see it only when it is published and public. */
  @Get(":id")
  @ApiOperation({ summary: "A tier list with its titles", description: "Its owner always sees it. Others see it only when it is published and public; otherwise it does not exist for them." })
  @ApiZodResponse(200, TierListSchema, "Tier list")
  @ApiResponse({ status: 401, description: "Требуется вход" })
  @ApiResponse({ status: 404, description: "Не найдено" })
  get(@CurrentUserId() userId: string, @Param(listParams) params: ListParams) {
    return this.tierLists.get(userId, params.id);
  }

  /** Saves the editor's state. Send the version you started from: a list changed elsewhere meanwhile answers 409. */
  @Put(":id")
  @RateLimit({ name: "tierlist-save", limit: 240, windowMs: 60 * 60_000 })
  @ApiOperation({ summary: "Save the editor's state", description: "Send the version you started from. If the list was changed elsewhere meanwhile, the answer is 409." })
  @ApiZodResponse(200, TierListSchema, "Saved")
  @ApiResponse({ status: 400, description: "Invalid input" })
  @ApiResponse({ status: 401, description: "Требуется вход" })
  @ApiResponse({ status: 403, description: "Not your tier list" })
  @ApiResponse({ status: 404, description: "Не найдено" })
  @ApiResponse({ status: 409, description: "Changed elsewhere" })
  save(
    @CurrentUserId() userId: string,
    @Param(listParams) params: ListParams,
    @Body(new ZodValidationPipe(SaveTierListSchema)) body: z.output<typeof SaveTierListSchema>,
  ) {
    return this.tierLists.save(userId, params.id, {
      ...body,
      items: body.items.map((item) => ({ kind: item.kind, id: item.id, tierId: item.tier_id })),
    });
  }

  @Post(":id/publish")
  @HttpCode(200)
  @ApiOperation({ summary: "Publish a tier list" })
  @ApiZodResponse(200, TierListSchema, "Updated")
  @ApiResponse({ status: 400, description: "Nothing to publish" })
  @ApiResponse({ status: 401, description: "Требуется вход" })
  @ApiResponse({ status: 403, description: "Not your tier list" })
  @ApiResponse({ status: 404, description: "Не найдено" })
  publish(@CurrentUserId() userId: string, @Param(listParams) params: ListParams) {
    return this.tierLists.setPublished(userId, params.id, true);
  }

  /** Takes a tier list back to drafts. */
  @Post(":id/unpublish")
  @HttpCode(200)
  @ApiOperation({ summary: "Take a tier list back to drafts" })
  @ApiZodResponse(200, TierListSchema, "Updated")
  @ApiResponse({ status: 400, description: "Nothing to publish" })
  @ApiResponse({ status: 401, description: "Требуется вход" })
  @ApiResponse({ status: 403, description: "Not your tier list" })
  @ApiResponse({ status: 404, description: "Не найдено" })
  unpublish(@CurrentUserId() userId: string, @Param(listParams) params: ListParams) {
    return this.tierLists.setPublished(userId, params.id, false);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a tier list" })
  @ApiResponse({ status: 204, description: "Deleted" })
  @ApiResponse({ status: 401, description: "Требуется вход" })
  @ApiResponse({ status: 403, description: "Not your tier list" })
  @ApiResponse({ status: 404, description: "Не найдено" })
  async remove(@CurrentUserId() userId: string, @Param(listParams) params: ListParams) {
    await this.tierLists.remove(userId, params.id);
  }
}
