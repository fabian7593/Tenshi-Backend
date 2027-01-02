# What you can build with Tenshi

> Español: [versión en español](../es/WHAT-YOU-CAN-BUILD.md)
> **Level:** for everybody, you do not need to program  ·  **Reading time:** 20 min

This guide is for the person who decides the business: what can be sold, to whom, how it is charged and what the customer sees. The words are simple on purpose. If you also want the switches and the code, read [SaaS models](SAAS-MODELS.md).

**SaaS** means a program that people use on the internet and pay for while they use it, like Slack or Canva. Nobody installs anything.

## Tenshi in three sentences

1. Tenshi is a ready-made base to build your own SaaS: sign-up, companies, teams, roles, plans, charges, languages and security are already done.
2. You bring the idea, and whoever builds it only makes **what makes your product different**: the appointments, the posts, the invoices.
3. It is free and open source: you pay for your server, your email service and what your payment company takes from each charge. Tenshi takes nothing. Its license (Apache-2.0) lets you sell what you build and keep your own code private; the [license](../../LICENSE) is what counts.

## Contents

- [1. Who is who](#1-who-is-who)
- [2. What kinds of product you can build](#2-what-kinds-of-product-you-can-build)
- [3. How you charge](#3-how-you-charge)
- [4. Your brand, the brand of your customer](#4-your-brand-the-brand-of-your-customer)
- [5. Languages](#5-languages)
- [6. Security and privacy](#6-security-and-privacy)
- [7. What you see as the owner](#7-what-you-see-as-the-owner)
- [8. What it does not include, and why](#8-what-it-does-not-include-and-why)
- [9. Questions your customers will ask](#9-questions-your-customers-will-ask)
- [10. What you need to begin](#10-what-you-need-to-begin)

## 1. Who is who

This is the most important part. Almost every doubt ("who pays?", "what does this person see?") is answered here.

| Who | What they are | What they do | Do they pay? |
|---|---|---|---|
| **You** (the *super admin*) | The owner of the SaaS | Create the plans, see every company and every payment, help the customers | No. **You collect** |
| **The owner of a company** | A person who signs up in your SaaS to get what it offers. They are your customer | Creates their company, chooses the plan and, if your SaaS has teams, invites their team | **Yes.** They pay you |
| **The team** | The team of that person, each one with a role | Work in the company, each one with their permissions | No |
| **The agency** | Only in a SaaS where one account manages several businesses | Gives each business it manages a space of its own. Those businesses do not see the agency nor each other | **Yes**, one plan for all the businesses it manages |

**Not every SaaS has a team.** In a SaaS for one person, like Midjourney, the one who signs up works alone: there are only you and your customers. And there is an agency only if your SaaS is for agencies (section 2 explains each kind).

Three ideas to remember:

- **People sign in, never companies.** A person signs in with their email. If they have more than one company, they choose which one to enter. One account, several companies.
- **The plan belongs to the company.** If a person of the team leaves, the plan and the work stay in the company.
- **Each company is a closed room.** What is in one company is never seen in another, even if the same person owns both.

### How a company is born

1. **A person signs up** with their name, email and password. That is their account, not the company yet.
2. Tenshi asks for **the name of their company**, and that person is now its owner. (Whoever was invited skips this step and enters the company that invited them.)
3. **The company chooses a plan and pays it.** The owner writes the card, or somebody of the team with that permission.
4. **The owner invites the team.** The team pays nothing.

**Is your SaaS for one person?** Then there is no step 2: the person has the plan and pays it.

**Does the owner leave?** First they hand the company over to another person of the team (Members › Hand over the company). The plan and the data stay. **The card of who leaves is taken out and never charged again.** The plan goes on until the day it is already paid for, and from then on the new owner pays it: a notice tells them until when and what to do.

### Who pays whom

Two examples, each with one kind of SaaS:

| Your SaaS | Who signs up | What you receive each month | Who pays nothing |
|---|---|---|---|
| **For companies with a team**, like Slack | 3 companies choose the plan Pro, at 7.00 | `3 × 7.00 = 21.00` | Their teams: the company pays for them |
| **For agencies**, like GoHighLevel | 1 agency chooses the plan Agency, at 29.00, which covers 3 businesses | `29.00` | The 3 businesses, to you: they pay the agency, outside your SaaS |

### "2 of 3": how to read it

- **"3 of 10 people"**: 3 people are in the company, and the plan allows 10.
- **"2 of 3 client workspaces"**: the agency has 2 clients, and the plan allows 3.

The word **seat** means the place of one person. If you buy 5 seats, 5 people enter. Somebody invited who has not entered yet also holds a place.

## 2. What kinds of product you can build

There are five kinds. The real products are examples of each kind, so you can go and look at them; they are not customers of Tenshi.

| Kind | Real products that work this way | An idea with Tenshi |
|---|---|---|
| **For one person** | Midjourney, the individual plan of Grammarly | An app to study with artificial intelligence: each student pays 7.00 a month and has their own notes |
| **For companies with a team** | Slack, Notion, GitHub | The appointments of a clinic: the clinic pays; the reception and the doctors enter, and each one sees what corresponds to them |
| **For one person or for a team** | Canva, Notion | Invoices for freelancers: the plan Solo is for one person, and the plan Team for five. Moving from one to the other is one click |
| **For agencies with clients** | GoHighLevel | Social media for agencies: the agency has 10 brands, and the owner of each brand enters to approve the posts |
| **For a company with many stores or brands** | Hootsuite, Mailchimp | Stock control: one company, five stores, and a single plan. The stores are a list: nobody enters "as a store" |

### Which one do I choose

Answer in order and stop at the first "yes":

1. Will your customers have **clients of their own who also enter**? The agency.
2. Will **several people** of the same customer work together? Companies with a team.
3. Will one company handle **many brands or stores**, but nobody from them enters? One company with a list of brands.
4. None of them? For one person. It is the simplest, and you can move to companies later without losing anything.

### A full example: social media for agencies

You want to sell a platform to publish on social media, and your customers are agencies.

- **The agency** signs up. It is your customer, and it pays one plan.
- **Each brand** it handles is a client workspace: its posts and its photos are apart.
- **The community manager** is a person of the agency. Enters only the brands assigned to them.
- **The owner of the brand** receives an invitation, enters, and approves the posts. Sees only their brand, with the logo of the agency.

You can charge it in two ways:

| | By number of brands | By person |
|---|---|---|
| How it is | Starter: 3 brands for 29.00. Studio: 10 brands for 79.00 | 15.00 for each person of the agency |
| An agency with 8 brands and 4 people pays | 79.00 | `4 × 15.00 = 60.00` |
| Good because | The price goes up when your cost goes up | It is easy to understand |

If you do not know, choose **by number of brands**. And if the owner of the brand will never enter, there is something simpler: one agency with a list of brands, and a plan that says how many it can have.

## 3. How you charge

You can change the plans and the prices whenever you want, from a screen. Whoever was already paying keeps their price.

### The plans

A plan is a name, a price and what it includes. These are the ones that come as an example, and you change them:

| | Free | Pro | Agency |
|---|---|---|---|
| A month | 0 | 7.00 | 29.00 |
| People | 2 | 10 | 10 |
| Clients of the agency | | | 3 |
| The logo and the color of the customer | No | Yes | Yes |
| Without your name | No | No | Yes |

You can charge by day, week, month or year, several months paid at once, or one payment forever.

*An example of a month.* You have 100 companies in Free, 40 in Pro and 5 in Agency. You receive `40 × 7.00 + 5 × 29.00 = 280.00 + 145.00 = 425.00`.

### By person

Instead of a fixed price, each person costs something. It is how Slack, Notion and GitHub charge.

*An example, at 7.00 for each person.*

| Day | What happens | What is charged |
|---|---|---|
| The 1st | The company begins with 3 people | `3 × 7.00 = 21.00` |
| The 16th | Two more people enter, with half the month left | Only the half that is left: `2 × 3.50 = 7.00` |
| The 1st of the next month | There are 5 | `5 × 7.00 = 35.00` |

**Which one do I choose, a fixed plan or by person?** A fixed plan, if your customers are small and want to know what they will pay. By person, if each new person gets a real benefit from your product.

### The free trial

The customer tries the paid plan, whole, for the days you decide: 14, for example. Before it ends, they get a notice.

- **Without a card** (how it comes): more people try it. When it ends, if they do not pay, they lose nothing: they go to the free plan.
- **With a card from the beginning**: fewer people try it, but more of them stay. Nothing is charged until the trial ends.

**Which one do I choose?** Without a card while your product is new. With a card if each trial costs you money.

Each customer has only one trial: opening a second company does not give another one.

### The credits

Credits are like the balance of a prepaid phone: each action spends some. They are useful when an action **costs you money**, as images or texts made with artificial intelligence do.

*An example.* An image costs 5 credits. The plan gives 300 each month: 60 images. Who needs more buys a pack of 500 credits: 100 images more. If an image fails, the credits are returned.

If the customer does not have enough, the app says it and does nothing: "It costs 5 credits and you have 3". And as they pay **before** using, you never lose money with a card that fails.

### Give it free, or with a discount

- **A complimentary plan**: you give a whole plan to somebody, for some months or forever. For a partner, a journalist, or a customer you owe an apology. It is never charged, and it is not mixed with your income.
- **A coupon**: a word that the customer types and that takes something off. "Half price for the first month": Pro goes from 7.00 to 3.50, and the next month it is 7.00 again. You decide how many times it can be used and until when.

### How the money reaches you

By card (with Stripe, PayPal or Tilopay), or by bank transfer or SINPE Móvil: there the customer sends the photo of the receipt, and somebody of your team approves it. Every payment gives a numbered receipt. You can give back a payment, all or a part.

### If you are beginning

Do not turn on everything. **A free plan and one paid plan by month** are enough. The rest (by person, credits, yearly, agencies) is already there for the day your customers ask for it.

## 4. Your brand, the brand of your customer

Your customer may want their people to see **their** logo, and not yours. There are four levels, and you decide which plan includes each one:

| Level | What their people see | The address they type | Does your name appear? |
|---|---|---|---|
| **Nothing** (how it comes) | Your logo and your colors | Yours: `app.yoursaas.com` | Yes |
| **Brand** | The logo, the color and the name of the customer, inside the app | Yours | Yes, small |
| **White label** | The same, and their own page to sign in, with their logo | Yours, with their name in it: `app.yoursaas.com/o/theircompany/sign-in` | Not if they hide it |
| **Own domain** | The same, the whole app | **Theirs**: `app.theircompany.com` | Not if they hide it |

Real products that do it: Slack shows the icon of each company, Shopify uses the domain of each store, and GoHighLevel gives agencies a white label.

**How does the customer put their own domain?** They write it, copy two lines to the place where they bought the domain, and press "Verify". Nothing more, and it is done only once.

**What does not change.** The payment receipts and the security emails always carry **your** name, because you are the one who charges and protects the account. And the emails go out from your address, although the invitations carry the name of the customer.

> **For whoever installs the server:** own domains need one preparation, once, so that each address opens with the padlock of the browser (HTTPS). A free program does it by itself from then on. The steps are in [Deployment](DEPLOYMENT.md#custom-domains-of-your-customers).

## 5. Languages

Tenshi speaks five languages: **English, Spanish, Portuguese (Brazil), Chinese and Japanese**. You choose which ones your SaaS uses.

- **Each person reads in theirs.** It is taken from their browser when they sign up, and they can change it. In the same company, the owner can read in Spanish and a person of the team in English.
- **It is not only the screens**: also the emails, the notices and the receipts.
- **You write your names in each language.** Your plan can be "Family" in English and "Familia" in Spanish. If you do not write one, the original is shown.
- **You can rewrite the notices.** If "Your payment failed" sounds cold, write your own text, in each language. And if you regret it, go back to the original.

Before selling in a new language, ask somebody who speaks it from birth to read the app.

## 6. Security and privacy

| What | In simple words |
|---|---|
| **Sign in with two steps** | Besides the password, a code from the phone. Each person turns it on, and you can make it mandatory for some roles |
| **Passwords** | After 3 mistakes, the account is locked for 15 minutes. Easy passwords are not accepted |
| **Where I am signed in** | Each person sees their open sessions and can close them |
| **Permissions** | Each person does only what their role allows |
| **Companies apart** | One company never sees the data of another |
| **The record** | What was done, who did it and when. It is kept for one year, and the security events for two |
| **Helping a customer** | You can enter a company to look, with a reason. You can only look, unless you configure it otherwise, and the company sees who entered and why |
| **My data** | Each person can download what the app keeps about them |
| **Delete my account** | Each person can do it alone. Whoever is the only owner of a company hands it over or closes it first |
| **Cards** | The number of the card goes straight to the payment company. It never passes through your server |

This helps you comply with the laws of data protection, but it does not replace your lawyer: the terms and the privacy policy of your business are yours.

## 7. What you see as the owner

- **The numbers**: how much comes in each month, how many customers you have, how many tried it and stayed, how many left and why.
- **The companies**: all of them, with their owner, their plan and their people. You can suspend one: meanwhile it is not charged, and the days it had paid are given back when it returns.
- **The plans, the coupons, the credits and the payments**: they are created and changed from screens.
- **The people**: all the accounts, and what each role can do.
- **The news by email**: you write to everybody, or to some. With the newsletter on, they arrive only to who said yes, and each email has a button to stop them.

## 8. What it does not include, and why

It is better to know it now than after promising it.

| What | Why not | What you can do |
|---|---|---|
| **Charging at the end of the month for what was used**, like electricity | The customer uses first and pays later: if the card fails, you lose | Credits: they pay first. It is how OpenAI charges companies that use its artificial intelligence |
| **A marketplace**, where others sell and you pay them | Splitting the money of other people has its own laws and taxes | Use a special service for that |
| **An online store**, with a cart and stock | Each store sells different things | If you want to sell products, use Shopify. Tenshi sells plans |
| **The official electronic invoice** of your country | Each country has its rules | Connect the service you already use. Tenshi gives a numbered receipt |
| **One panel for several products** | Each SaaS is separate: simpler and safer | One installation for each product |
| **Emails from the address of your customer** | Each one would have to prove that the address is theirs | The emails carry their name, and your address |
| **An app in the stores of the phone** | It is another project | The web opens well on a phone |
| **Languages written from right to left** (Arabic, Hebrew) | The emails and the receipts are not ready | The five languages, or another one that is written from left to right |
| **Your idea** | That is what makes you different | Whoever builds it makes it on top of Tenshi |

## 9. Questions your customers will ask

**Do I lose data if I go down to a smaller plan?**
No. Nothing is deleted. If you have 4 people and the smaller plan allows 2, the app asks you to choose who stays before changing.

**And if I cancel?**
You can always cancel, and you keep the plan until the end of what you paid. Then you go to the free plan. What does not fit is **paused**: the last people who joined stop entering, but their work stays. If you come back to the bigger plan, they come back by themselves.

**What if I do not pay?**
If the card fails, it is tried again on the next two days, and everything keeps working for 3 days. If it is not solved, you go to the free plan, as with a cancel. No data is deleted.

**Can you have customers who do not pay?**
Yes. With the free plan, or with a complimentary plan that you give to whoever you want.

**Do I have to buy a place for each person?**
Only if the plan is by person. In a fixed plan, they come in up to the limit.

**Can I be in two companies?**
Yes, with the same email and the same password. You change from one to the other with a menu.

**My agency has 3 clients and I want 5. What do I do?**
Move up a plan. Or pause one of the clients: it does not count while it is paused, and its data stays.

**My client wants to leave my agency and keep their things.**
You hand the space over to them: from then on it is theirs, with everything inside, and they pay for it. You can stay as a helper, or leave.

**Can you see my things?**
The owner of the SaaS can enter to help you, with a reason. They only look, unless the service is configured in another way, and you have the list of every visit.

**What if you raise the prices?**
Whoever already pays keeps their price. The new one is for whoever arrives later.

**Can I get my money back?**
The owner of the SaaS can give back a payment, all or a part. When, is up to the rules of each business.

## 10. What you need to begin

1. **An idea and a first customer** in mind. Choose the kind of product in [section 2](#2-what-kinds-of-product-you-can-build).
2. **Somebody who builds it.** Tenshi brings the base; your function is programmed. A developer can do it, also with the help of an assistant of artificial intelligence: Tenshi comes with instructions for it.
3. **A server**, a domain and an email service.
4. **An account in a payment company** (Stripe, PayPal or Tilopay), or only your bank account to begin with transfers.
5. **Your terms and your privacy policy.**

What to say to whoever builds it, in one sentence: "I want a SaaS of *this kind*, with *these plans*, in *these languages*". With that they can go to [SaaS models](SAAS-MODELS.md), and then to [Getting started](GETTING-STARTED.md).
