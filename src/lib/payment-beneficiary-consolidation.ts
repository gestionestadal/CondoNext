export interface PaymentProperty {
  street?: string;
  house?: string;
  houseNumber?: string;
  tower?: string;
  building?: string;
  apartment?: string;
}

export interface OrdinaryBeneficiaryLine {
  ownerId: string;
  amount: number;
  property?: PaymentProperty;
}

export interface ExtraordinaryBeneficiaryLine extends OrdinaryBeneficiaryLine {
  extraordinaryDebtId: string;
  isOwn?: boolean;
}

export interface ConsolidatedOrdinaryLine<T extends OrdinaryBeneficiaryLine> {
  ownerId: string;
  propertyKey: string;
  property: PaymentProperty;
  amount: number;
  lines: T[];
}

export interface ConsolidatedExtraordinaryLine<T extends ExtraordinaryBeneficiaryLine> {
  ownerId: string;
  debtId: string;
  amount: number;
  isOwn?: boolean;
  lines: T[];
}

const normalize = (value: unknown) => String(value ?? '').trim().toLocaleLowerCase();

export function paymentPropertyKey(property?: PaymentProperty): string {
  const fields = [
    property?.street,
    property?.house ?? property?.houseNumber,
    property?.tower,
    property?.building,
    property?.apartment,
  ].map(normalize);
  return fields.some(Boolean) ? JSON.stringify(fields) : 'unassigned';
}

function validAmount(amount: number): boolean {
  return Number.isFinite(amount) && amount > 0;
}

/** Consolidates ordinary lines by owner and structural property, preserving input order. */
export function consolidateOrdinaryLines<T extends OrdinaryBeneficiaryLine>(
  lines: T[],
): ConsolidatedOrdinaryLine<T>[] {
  const groups = new Map<string, ConsolidatedOrdinaryLine<T>>();
  for (const line of lines) {
    if (!line.ownerId || !validAmount(line.amount)) {
      throw new Error('PAYMENT_INVALID_BENEFICIARY_AMOUNT');
    }
    const property = line.property ?? {};
    const propertyKey = paymentPropertyKey(property);
    const key = JSON.stringify([line.ownerId, propertyKey]);
    const current = groups.get(key);
    if (current) {
      current.amount += line.amount;
      if (!validAmount(current.amount)) throw new Error('PAYMENT_INVALID_BENEFICIARY_AMOUNT');
      current.lines.push(line);
    } else {
      groups.set(key, {
        ownerId: line.ownerId,
        propertyKey,
        property: { ...property },
        amount: line.amount,
        lines: [line],
      });
    }
  }
  return [...groups.values()];
}

/** Resolves legacy debts without property only when the owner has exactly one property. */
export function resolveOrdinaryDebtProperty<T extends PaymentProperty>(
  debtProperty: T | undefined,
  ownerProperties: T[],
): T {
  if (debtProperty && paymentPropertyKey(debtProperty) !== 'unassigned') {
    if (ownerProperties.length === 0) return debtProperty;
    const supplied = [
      [normalize(debtProperty.street), normalize(debtProperty.street)],
      [normalize(debtProperty.house ?? debtProperty.houseNumber), normalize(debtProperty.house ?? debtProperty.houseNumber)],
      [normalize(debtProperty.tower), normalize(debtProperty.tower)],
      [normalize(debtProperty.building), normalize(debtProperty.building)],
      [normalize(debtProperty.apartment), normalize(debtProperty.apartment)],
    ].map(([value]) => value).filter(Boolean);
    const matches = ownerProperties.filter(candidate => {
      const candidateValues = [
        normalize(candidate.street),
        normalize(candidate.house ?? candidate.houseNumber),
        normalize(candidate.tower),
        normalize(candidate.building),
        normalize(candidate.apartment),
      ];
      const suppliedValues = [
        normalize(debtProperty.street),
        normalize(debtProperty.house ?? debtProperty.houseNumber),
        normalize(debtProperty.tower),
        normalize(debtProperty.building),
        normalize(debtProperty.apartment),
      ];
      return suppliedValues.every((value, index) => !value || value === candidateValues[index]);
    });
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new Error('PAYMENT_DEBT_PROPERTY_AMBIGUOUS');
    throw new Error('PAYMENT_DEBT_PROPERTY_NOT_OWNED');
  }
  if (ownerProperties.length === 1 && paymentPropertyKey(ownerProperties[0]) !== 'unassigned') {
    return ownerProperties[0];
  }
  throw new Error('PAYMENT_DEBT_PROPERTY_AMBIGUOUS');
}

/** Consolidates repeated payments against one extraordinary debt into a single amount. */
export function consolidateExtraordinaryLines<T extends ExtraordinaryBeneficiaryLine>(
  lines: T[],
): ConsolidatedExtraordinaryLine<T>[] {
  const groups = new Map<string, ConsolidatedExtraordinaryLine<T>>();
  for (const line of lines) {
    if (!line.ownerId || !line.extraordinaryDebtId || !validAmount(line.amount)) {
      throw new Error('PAYMENT_INVALID_EXTRAORDINARY_AMOUNT');
    }
    const key = JSON.stringify([line.ownerId, line.extraordinaryDebtId]);
    const current = groups.get(key);
    if (current) {
      if (current.isOwn !== line.isOwn) {
        throw new Error('PAYMENT_EXTRAORDINARY_OWNERSHIP_CONFLICT');
      }
      current.amount += line.amount;
      if (!validAmount(current.amount)) throw new Error('PAYMENT_INVALID_EXTRAORDINARY_AMOUNT');
      current.lines.push(line);
    } else {
      groups.set(key, {
        ownerId: line.ownerId,
        debtId: line.extraordinaryDebtId,
        amount: line.amount,
        isOwn: line.isOwn,
        lines: [line],
      });
    }
  }
  return [...groups.values()];
}
