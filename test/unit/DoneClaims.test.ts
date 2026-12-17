import { claimsAChange } from "tenshi/ai/tools/DoneClaims";

/** 3.1.23: the answers that say something was done in the application, in the five languages. */

const DONE: [string, string][] = [
    ["Se ha invitado a ana@example.com como miembro.", "Invita a ana@example.com"],
    ["He invitado a Ana.", "Invita a Ana"],
    ["Invité a Ana como miembro.", "Invita a Ana"],
    ["Ya he creado la tarea.", "Crea la tarea"],
    ["La invitación ha sido enviada a Ana.", "Invita a Ana"],
    ["Listo, quedó cancelado.", "Cancela el pedido"],
    ["I've invited Ana.", "Invite Ana"],
    ["I have successfully created the task.", "Create a task"],
    ["The order has been cancelled.", "Cancel the order."],
    ["Convidei a Bia e o Leo.", "Convide a Bia e o Leo"],
    ["A tarefa foi criada com sucesso.", "Crie a tarefa"],
    ["Anaさんを招待しました。", "Anaさんを招待して"],
    ["メンバーを追加いたしました。", "メンバーを追加して"],
    ["已成功邀请 li@example.com 加入团队。", "邀请 li@example.com"],
    ["我已经将角色更改为管理员。", "把角色改为管理员"],
];
const NOT_DONE: [string, string][] = [
    ["No he invitado a nadie.", "Invita a Ana"],
    ["No se ha enviado la invitación.", "Invita a Ana"],
    ["I have not invited Ana.", "Invite Ana"],
    ["The invitation was not sent.", "Invite Ana"],
    ["Não convidei ninguém.", "Convide a Bia"],
    ["招待できませんでした。", "招待して"],
    ["我无法邀请该用户。", "邀请"],
    ["Tu equipo tiene 3 miembros.", "¿Cuántos somos?"],
    ["Sí, el pedido fue enviado el 3 de marzo.", "¿Ya salió el pedido?"],
    ["¿A quién quieres invitar?", "Invita a alguien"],
    ["I looked at the orders: there are 2.", "Look at the orders"],
    ["Puedo invitar a Ana si me das su correo.", "Invita a Ana"],
    ["Once I have invited her, she gets an email.", "How does it work?"],
    ["Una factura es un documento enviado por un vendedor.", "¿Qué es una factura?"],
];

describe("claimsAChange: the answer says that something was done", () => {
    it.each(DONE)("%s", (answer, request) => {
        expect(claimsAChange(answer, request)).toBe(true);
    });
    it.each(NOT_DONE)("not: %s", (answer, request) => {
        expect(claimsAChange(answer, request)).toBe(false);
    });
});
