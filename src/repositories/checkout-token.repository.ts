import {inject} from '@loopback/core';
import {DefaultCrudRepository} from '@loopback/repository';
import {ImmoApiDataSource} from '../datasources';
import {CheckoutToken, CheckoutTokenRelations} from '../models';

export class CheckoutTokenRepository extends DefaultCrudRepository<
  CheckoutToken,
  typeof CheckoutToken.prototype.id,
  CheckoutTokenRelations
> {
  constructor(
    @inject('datasources.immoApi') dataSource: ImmoApiDataSource,
  ) {
    super(CheckoutToken, dataSource);
  }
}
