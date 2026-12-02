import { inject } from '@angular/core';
import { HttpInterceptorFn } from '@angular/common/http';
import { isAccountRequest } from '../services/auth.service';
import { RoomSessionService } from '../services/room-session.service';

/**
 * Adds the room token to API requests made from inside a room. Les routes des
 * comptes ne le reçoivent pas : le compte a sa propre session (cookie).
 */
export const roomTokenInterceptor: HttpInterceptorFn = (request, next) => {
  const token = isAccountRequest(request.url) ? null : inject(RoomSessionService).token();

  return next(
    token
      ? request.clone({
          setHeaders: { Authorization: `Bearer ${token}` },
        })
      : request,
  );
};
