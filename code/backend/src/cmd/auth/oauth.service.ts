import { createHash, randomBytes } from "node:crypto";
import { Types } from "mongoose";
import { cleanLine, ENV, HttpError, isDuplicateKeyError } from "../../lib";
import { UserModel, type UserDocument } from "../user/user.model";
import { NAME_MAX_LENGTH, NameSchema } from "../user/user.schema";
import { bannedError, toUserResponse } from "../user/user.service";
import { FolderModel } from "../folders/folders.models";
import { DismissedModel } from "../home/home.models";
import { NotificationModel } from "../notifications/notifications.models";
import {
  ActivityModel,
  EventCommentModel,
  EventReactionModel,
  FollowModel,
  LikeModel,
  TextReviewModel,
} from "../social/social.models";
import { ReportModel, TicketModel } from "../support/support.models";
import { TierListModel } from "../tierlists/tierlists.models";
import { EmailTokenModel, SessionModel } from "./auth.models";
import { authService, type RequestMeta } from "./auth.service";
import { OAuthLinkModel, OAuthStateModel } from "./oauth.models";
import { getProvider, providerTitle, type ProviderProfile } from "./oauth.providers";

const STATE_TTL_MS = 10 * 60 * 1000;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const randomToken = () => randomBytes(32).toString("base64url");

/** Every provider sends the person back to one page of the frontend, which hands the answer to `finish`. */
export const callbackUrl = (provider: string) => `${ENV.PUBLIC_URL}/auth/callback/${provider}`;

/** Only a path on this site: an absolute address would let a link send people elsewhere after signing in. */
const safeRedirect = (value: string | undefined): string | null =>
  value && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") ? value : null;

/** The provider's name held to our name rules; a name that does not fit becomes the neutral default. */
function nameFrom(profile: ProviderProfile): string {
  const cleaned = cleanLine(profile.name).replace(/[[\]]/g, "").slice(0, NAME_MAX_LENGTH).trim();
  return NameSchema.safeParse(cleaned).success ? cleaned : "Пользователь";
}

async function promoteSuperAdmin(user: UserDocument) {
  if (ENV.SUPERADMIN_EMAIL && user.email === ENV.SUPERADMIN_EMAIL && user.emailVerifiedAt) {
    await UserModel.updateOne({ _id: user._id }, { $set: { role: "superadmin" } });
  }
}

async function addLink(userId: Types.ObjectId | string, provider: string, profile: ProviderProfile) {
  try {
    await OAuthLinkModel.create({ provider, subject: profile.subject, user: userId, label: profile.label.slice(0, 200) });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const taken = await OAuthLinkModel.findOne({ provider, subject: profile.subject }).lean();
    if (taken && String(taken.user) !== String(userId)) {
      throw new HttpError(409, `Этот аккаунт ${providerTitle(provider)} уже привязан к другому профилю`);
    }
    if (!taken) throw new HttpError(409, `К профилю уже привязан другой аккаунт ${providerTitle(provider)}`);
  }
  await UserModel.updateOne({ _id: userId }, { $addToSet: { linkedProviders: provider } });
}

/**
 * The provider proved the person owns this address, and an account with it exists. If that account never
 * confirmed the address, whoever made it may not own the mailbox, so the password they chose is dropped and
 * their devices signed out (the same as a password reset by letter would do).
 */
async function claimByEmail(user: UserDocument, provider: string, profile: ProviderProfile): Promise<UserDocument> {
  if (!user.emailVerifiedAt) {
    await UserModel.updateOne(
      { _id: user._id },
      { $set: { emailVerifiedAt: new Date() }, $unset: { password: "" }, $inc: { tokenVersion: 1 } },
    );
    await SessionModel.deleteMany({ user: user._id });
  }
  await addLink(user._id, provider, profile);
  const fresh = (await UserModel.findById(user._id)) ?? user;
  await promoteSuperAdmin(fresh);
  return fresh;
}

async function createUser(provider: string, profile: ProviderProfile): Promise<UserDocument> {
  // A taken address was handled by the caller; a race for it simply leaves the new account without one.
  const withEmail = profile.email ? { email: profile.email, emailVerifiedAt: new Date() } : {};
  let user: UserDocument;
  try {
    user = await UserModel.create({ name: nameFrom(profile), linkedProviders: [], ...withEmail });
  } catch (error) {
    if (!isDuplicateKeyError(error) || !profile.email) throw error;
    user = await UserModel.create({ name: nameFrom(profile), linkedProviders: [] });
  }
  try {
    await addLink(user._id, provider, profile);
  } catch (error) {
    // The same person finished two sign-ins at once: the other one made the account.
    await UserModel.deleteOne({ _id: user._id });
    throw error;
  }
  await promoteSuperAdmin(user);
  return (await UserModel.findById(user._id)) ?? user;
}

/** Whether the account holds anything its owner would miss: ratings, lists, writing, follows, support. */
async function hasOwnContent(user: UserDocument): Promise<boolean> {
  if (user.reviews.length || user.watchlist.length) return true;
  const id = user._id;
  const found = await Promise.all([
    FolderModel.exists({ user: id }),
    TierListModel.exists({ user: id }),
    TextReviewModel.exists({ user: id }),
    EventCommentModel.exists({ user: id }),
    LikeModel.exists({ user: id }),
    EventReactionModel.exists({ user: id }),
    FollowModel.exists({ follower: id }),
    TicketModel.exists({ user: id }),
    ReportModel.exists({ reporter: id }),
  ]);
  return found.some(Boolean);
}

/** Removes an account that has nothing in it, with what the system made for it on its own. */
async function deleteEmptyAccount(userId: Types.ObjectId) {
  await Promise.all([
    SessionModel.deleteMany({ user: userId }),
    EmailTokenModel.deleteMany({ user: userId }),
    NotificationModel.deleteMany({ user: userId }),
    ActivityModel.deleteMany({ user: userId }),
    DismissedModel.deleteMany({ user: userId }),
    FollowModel.deleteMany({ followee: userId }),
    OAuthLinkModel.deleteMany({ user: userId }),
  ]);
  await UserModel.deleteOne({ _id: userId });
}

export type MovedFrom = { name: string; removed: boolean };

/**
 * Ties the provider account to `owner`. When it already signs in to another profile, the person has just proved
 * it is theirs (they completed the provider's sign-in), so it is moved here instead of leaving them stuck:
 * - the other profile keeps another way in (address and password, another service) → it simply loses this one;
 * - the other profile has no other way in and nothing in it (made by mistake a minute ago) → it is removed;
 * - it has no other way in but holds ratings or lists → refused, with the way out: those would be lost.
 */
async function linkOrMove(owner: UserDocument, provider: string, profile: ProviderProfile): Promise<MovedFrom | null> {
  const title = providerTitle(provider);
  const taken = await OAuthLinkModel.findOne({ provider, subject: profile.subject });
  if (!taken || String(taken.user) === String(owner._id)) {
    await addLink(owner._id, provider, profile);
    return null;
  }
  const other = await UserModel.findById(taken.user);
  if (!other) {
    await OAuthLinkModel.deleteOne({ _id: taken._id });
    await addLink(owner._id, provider, profile);
    return null;
  }
  if (await OAuthLinkModel.exists({ user: owner._id, provider })) {
    throw new HttpError(409, `К профилю уже привязан другой аккаунт ${title}. Сначала отвяжите его.`);
  }
  // A blocked profile keeps its links: moving them out would help get around the block.
  if (other.bannedAt) throw new HttpError(409, `Этот аккаунт ${title} уже привязан к другому профилю`);

  const otherLinks = await OAuthLinkModel.countDocuments({ user: other._id });
  const otherCanSignIn = Boolean(other.email && other.password) || otherLinks > 1;
  const removable = !otherCanSignIn && !(await hasOwnContent(other));
  if (!otherCanSignIn && !removable) {
    throw new HttpError(
      409,
      `Этот аккаунт ${title} — единственный способ входа в другой профиль «${other.name}», и в нём есть оценки или записи. ` +
        `Чтобы их не потерять, войдите в тот профиль через ${title}, задайте там почту и пароль и отвяжите ${title}, ` +
        `а потом привяжите его здесь.`,
    );
  }

  try {
    const moved = await OAuthLinkModel.updateOne(
      { _id: taken._id, user: other._id },
      { $set: { user: owner._id, label: profile.label.slice(0, 200), linkedAt: new Date() } },
    );
    if (moved.modifiedCount === 0) throw new HttpError(409, "Привязка изменилась одновременно в другом окне. Попробуйте ещё раз.");
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new HttpError(409, `К профилю уже привязан другой аккаунт ${title}. Сначала отвяжите его.`);
    }
    throw error;
  }
  await Promise.all([
    UserModel.updateOne({ _id: owner._id }, { $addToSet: { linkedProviders: provider } }),
    UserModel.updateOne({ _id: other._id }, { $pull: { linkedProviders: provider } }),
  ]);
  if (removable) await deleteEmptyAccount(other._id);
  return { name: other.name, removed: removable };
}

export type FinishResult =
  | { mode: "signed_in"; token: string; user: ReturnType<typeof toUserResponse>; created: boolean; redirect: string | null }
  | { mode: "linked"; provider: string; redirect: string | null; moved_from: MovedFrom | null };

export const oauthService = {
  /** Saves the pending sign-in and returns the provider's page to send the browser to. */
  async start(providerId: string, options: { redirect?: string; linkUserId?: string }) {
    const provider = getProvider(providerId);
    const state = randomToken();
    const pending = { state, verifier: randomToken(), nonce: randomToken(), redirectUri: callbackUrl(provider.id) };
    await OAuthStateModel.create({
      stateHash: sha256(state),
      provider: provider.id,
      verifier: pending.verifier,
      nonce: pending.nonce,
      redirect: safeRedirect(options.redirect),
      linkUser: options.linkUserId ?? null,
      expiresAt: new Date(Date.now() + STATE_TTL_MS),
    });
    return { url: provider.authorizeUrl(pending) };
  },

  async finish(providerId: string, params: Record<string, string>, meta: RequestMeta): Promise<FinishResult> {
    const provider = getProvider(providerId);
    // One use only: reloading the callback page must not sign in twice.
    const saved = params.state
      ? await OAuthStateModel.findOneAndDelete({ stateHash: sha256(params.state), provider: provider.id, expiresAt: { $gt: new Date() } })
      : null;
    if (!saved) throw new HttpError(400, "Ссылка входа устарела. Начните вход заново.");

    const profile = await provider.finish(params, {
      state: params.state!,
      verifier: saved.verifier,
      nonce: saved.nonce,
      redirectUri: callbackUrl(provider.id),
    });
    const redirect = saved.redirect ?? null;

    if (saved.linkUser) {
      const owner = await UserModel.findById(saved.linkUser);
      if (!owner) throw new HttpError(401, "Аккаунт больше не существует. Войдите снова.");
      if (owner.bannedAt) throw bannedError(owner.banReason);
      const movedFrom = await linkOrMove(owner, provider.id, profile);
      return { mode: "linked", provider: provider.id, redirect, moved_from: movedFrom };
    }

    let created = false;
    let user: UserDocument | null = null;
    const link = await OAuthLinkModel.findOne({ provider: provider.id, subject: profile.subject }).lean();
    if (link) {
      user = await UserModel.findById(link.user);
      // The account was removed while the link stayed behind: start over with a new one.
      if (!user) await OAuthLinkModel.deleteOne({ _id: link._id });
    }
    if (!user && profile.email) {
      const sameEmail = await UserModel.findOne({ email: profile.email });
      if (sameEmail) {
        if (sameEmail.bannedAt) throw bannedError(sameEmail.banReason);
        user = await claimByEmail(sameEmail, provider.id, profile);
      }
    }
    if (!user) {
      user = await createUser(provider.id, profile);
      created = true;
    }
    if (user.bannedAt) throw bannedError(user.banReason);

    return {
      mode: "signed_in",
      token: await authService.startSession(user, meta),
      user: toUserResponse(user),
      created,
      redirect,
    };
  },

  async listLinks(userId: string) {
    const links = await OAuthLinkModel.find({ user: userId }).sort({ linkedAt: 1 }).lean();
    return links.map((link) => ({ provider: link.provider, label: link.label ?? "", linked_at: link.linkedAt.toISOString() }));
  },

  /** Refused when nothing else would be left to sign in with. */
  async unlink(userId: string, provider: string) {
    const user = await UserModel.findById(userId).select("email password");
    if (!user) throw new HttpError(401, "Аккаунт больше не существует. Войдите снова.");
    const links = await OAuthLinkModel.find({ user: userId }).select("provider").lean();
    if (!links.some((link) => link.provider === provider)) throw new HttpError(404, "Этот способ входа не привязан");
    const canUsePassword = Boolean(user.email && user.password);
    if (links.length === 1 && !canUsePassword) {
      throw new HttpError(
        400,
        user.email
          ? "Это единственный способ входа. Сначала задайте пароль."
          : "Это единственный способ входа. Сначала добавьте почту и задайте пароль.",
      );
    }
    await OAuthLinkModel.deleteOne({ user: userId, provider });
    await UserModel.updateOne({ _id: userId }, { $pull: { linkedProviders: provider } });
  },
};
