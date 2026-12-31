import type { CookieOptions, Request, Response } from 'express';
import { sendSuccess } from '../../../utils/response.util.js';
import { omsConfig } from '../config.js';
import { authService } from '../services/auth.service.js';
import { actorOf } from '../types/index.js';
import { bodyOf } from '../validators/validate.js';

const cookie = (): CookieOptions => ({
    httpOnly: true,
    secure: omsConfig.isProduction || omsConfig.cookieSameSite === 'none',
    sameSite: omsConfig.cookieSameSite,
    path: omsConfig.cookiePath,
});
const setRefresh = (res: Response, token: string) =>
    res.cookie(omsConfig.refreshCookie, token, { ...cookie(), maxAge: omsConfig.refreshTokenDays * 86_400_000 });
const refreshToken = (req: Request) => req.cookies?.[omsConfig.refreshCookie] as string | undefined;

export const authController = {
    async login(req: Request, res: Response) {
        const { email, password } = bodyOf(req);
        const { refresh, ...session } = await authService.login(email, password, { ip: req.ip ?? '', user_agent: String(req.headers['user-agent'] ?? '') });
        setRefresh(res, refresh);
        sendSuccess(res, session, 'Signed in');
    },
    async refresh(req: Request, res: Response) {
        const { refresh, ...session } = await authService.refresh(refreshToken(req));
        if (refresh) setRefresh(res, refresh);
        sendSuccess(res, session);
    },
    async logout(req: Request, res: Response) {
        await authService.logout(refreshToken(req), req.ip ?? '');
        res.clearCookie(omsConfig.refreshCookie, cookie());
        sendSuccess(res, null, 'Signed out');
    },
    async me(req: Request, res: Response) {
        sendSuccess(res, await authService.me(actorOf(req)));
    },
    async changePassword(req: Request, res: Response) {
        const { current_password, new_password } = bodyOf(req);
        await authService.changePassword(actorOf(req), current_password, new_password);
        sendSuccess(res, null, 'Password changed');
    },
};
