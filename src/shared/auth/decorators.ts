import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { MerchantPrincipal, RequestWithPrincipal } from './principal.js';

export const IS_PUBLIC = 'auth:public';
export const OPERATOR_ONLY = 'auth:operator-only';

/** Opts a route or controller out of authentication (health checks, diagnostics). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Accepts only the operator key; merchant keys are rejected. */
export const OperatorOnly = () => SetMetadata(OPERATOR_ONLY, true);

/** The authenticated merchant of the request. */
export const CurrentMerchant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): MerchantPrincipal => {
    const { principal } = context
      .switchToHttp()
      .getRequest<RequestWithPrincipal>();
    if (principal?.kind !== 'merchant') {
      // A route using this decorator must not be public or operator-only.
      throw new Error('CurrentMerchant used on a route without a merchant');
    }
    return principal;
  },
);
