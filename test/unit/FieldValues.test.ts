import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";
import { EntityChoices, FieldValueError, assertFieldValues, choicesOf, isDay, udcList } from "@TenshiJS/entity/FieldValues";
import { fieldErrorsOf } from "@TenshiJS/errors/FieldErrors";

/*
    What a field accepts (tenshi/entity/FieldValues.ts) without a database: the fixed options of the code, the codes of a list of
    the UDC, and the days and instants. The whole way (a request that sends a wrong value) is in test/e2e/ModuleGenerator.e2e.test.ts.
*/

@Entity("fv_pets")
class Pet {
    static readonly choices: EntityChoices = { status: ["home", "clinic"], kind: udcList("PET_KIND") };

    @PrimaryGeneratedColumn()
    id: number;

    @Column({ type: "varchar", length: 60 })
    status: string;

    @Column({ type: "varchar", length: 100, nullable: true })
    kind: string | null;

    @Column({ type: "date", nullable: true })
    birthday: string | null;

    @Column({ type: "datetime", nullable: true })
    visit: Date | null;
}

const columns = [["status", "varchar"], ["kind", "varchar"], ["birthday", "date"], ["visit", "datetime"]].map(([propertyName, type]) => ({ propertyName, type }));
/** A manager with the options of the lists it is given; it counts how many times it is asked. */
function managerWith(codes: string[]) {
    const manager = { asked: 0, connection: { getMetadata: () => ({ columns, target: Pet }) }, find: async () => { manager.asked += 1; return codes.map(code => ({ code, type: "PET_KIND" })); } };
    return manager as any;
}
const errorsOf = async (row: any, before: any = null, codes = ["PET_KIND_DOG"]) => {
    try {
        await assertFieldValues(managerWith(codes), Pet, [row], before);
        return [];
    } catch (error) {
        expect(error).toBeInstanceOf(FieldValueError);
        return fieldErrorsOf(error).map(({ field, code }) => `${field}:${code}`);
    }
};

describe("isDay", () => {
    it("accepts only a real day written as YYYY-MM-DD", () => {
        expect(["2026-05-04", "2024-02-29", "1950-12-31"].every(isDay)).toBe(true);
        expect(["2026-02-29", "2026-13-01", "2026-5-4", "04/05/2026", "2026-05-04T00:00:00Z", ""].some(isDay)).toBe(false);
    });
});

describe("assertFieldValues", () => {
    it("reads what the entity says of its fields", () => {
        expect(choicesOf(Pet)).toBe(Pet.choices);
        expect(choicesOf(class Plain {})).toEqual({});
    });

    it("accepts the values of each field, null, and a field that was not sent", async () => {
        expect(await errorsOf({ status: "home", kind: "PET_KIND_DOG", birthday: "2020-05-04", visit: "2026-01-31T12:00:00Z" })).toEqual([]);
        expect(await errorsOf({ status: "clinic", kind: null, birthday: null, visit: new Date() })).toEqual([]);
        expect(await errorsOf({})).toEqual([]);
    });

    it("says every field that is wrong at once", async () => {
        expect(await errorsOf({ status: "Home", kind: "PET_KIND_CAT", birthday: "2026-02-30", visit: "tomorrow" })).toEqual(expect.arrayContaining([
            "status:invalid", "kind:invalid", "birthday:format", "visit:format",
        ]));
        // The codes of a list are exact: MariaDB would find "pet_kind_dog" too
        expect(await errorsOf({ kind: "pet_kind_dog" })).toEqual(["kind:invalid"]);
    });

    it("does not check again a value the row already had: its option may have been removed since", async () => {
        expect(await errorsOf({ kind: "PET_KIND_OLD", status: "home" }, { kind: "PET_KIND_OLD", status: "gone" })).toEqual([]);
        expect(await errorsOf({ kind: "PET_KIND_OLD" }, { kind: "PET_KIND_DOG" })).toEqual(["kind:invalid"]);
    });

    it("asks for the lists once for many rows, and not at all without one", async () => {
        const manager = managerWith(["PET_KIND_DOG"]);
        await assertFieldValues(manager, Pet, [{ kind: "PET_KIND_DOG" }, { kind: "PET_KIND_DOG" }], null);
        expect(manager.asked).toBe(1);
        const none = managerWith([]);
        await assertFieldValues(none, Pet, [{ status: "home" }], null);
        expect(none.asked).toBe(0);
    });
});
