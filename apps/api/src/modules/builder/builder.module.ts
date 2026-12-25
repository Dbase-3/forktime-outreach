import { Module } from "@nestjs/common";
import { BuilderController, TranslateController } from "./builder.controller";
import { BuilderService } from "./builder.service";
import { Translator } from "./translator";
import { DocumentBuilder } from "./document-builder";
import { DocumentController } from "./document.controller";
import { BillingModule } from "../billing/billing.module";
import { LinesController } from "./lines.controller";
import { LineVoice } from "./line-voice";
import { KnownAnswers } from "./known-answers";
import { LineWriter } from "./line-writer";
import { SaidAsModule } from "./said-as";

@Module({ imports: [BillingModule, SaidAsModule], controllers: [BuilderController, TranslateController, DocumentController, LinesController], providers: [BuilderService, Translator, DocumentBuilder, LineWriter, LineVoice, KnownAnswers] })
export class BuilderModule {}
