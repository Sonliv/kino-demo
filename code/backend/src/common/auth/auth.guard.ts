import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { HttpError } from "../errors/http-error.js";
import { type Access, ACCESS_KEY, MIN_ROLE_KEY } from "./auth.decorators.js";
import type { AuthRequest, TokenPayload } from "./auth.types.js";
import { type Role, roleRank } from "./roles.js";
import { SessionVerifier } from "./session-verifier.js";

const EXPIRED = "Сессия истекла или недействительна. Войдите снова.";

/** Global guard: token, then the live account behind it, then the role the route asks for. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly sessions: SessionVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, targets);
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const header = request.headers.authorization;

    if (access === "public" || (access === "guest" && !header)) return true;

    request.auth = await this.verify(header);
    // A valid signature is not enough: the user must still exist and the token must not predate a password change.
    const session = await this.sessions.assertActive(request.auth);
    request.role = session.role ?? "user";

    const minimum = this.reflector.getAllAndOverride<Role | undefined>(MIN_ROLE_KEY, targets);
    if (minimum && roleRank(request.role) < roleRank(minimum)) throw new HttpError(403, "Недостаточно прав");
    return true;
  }

  private async verify(header: string | undefined): Promise<TokenPayload> {
    const token = header?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw new HttpError(401, EXPIRED);
    try {
      return await this.jwt.verifyAsync<TokenPayload>(token, { algorithms: ["HS256"] });
    } catch {
      throw new HttpError(401, EXPIRED);
    }
  }
}
