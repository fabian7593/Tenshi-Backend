/**
 * TINYINT columns that an entity declares as `boolean`: the driver gives 0 / 1, the contract
 * (openapi.json) says boolean. Reads turn 0/1 into false/true (null stays null); writes turn
 * true/false into 1/0. Numbers 0/1 are still accepted on write (old code keeps working).
 */
export const booleanTinyint = {
  to: (value: unknown) => {
    if (value === null || value === undefined) return value;
    if (value === true || value === 1 || value === "1") return 1;
    if (value === false || value === 0 || value === "0") return 0;
    return value; // FindOperator and the like: TypeORM wraps them on its own
  },
  from: (value: unknown): boolean | null => {
    if (value === null || value === undefined) return null;
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return value !== "0" && value !== "";
    return Number(value) !== 0;
  },
};
