import { Module } from "@nestjs/common";
import { BuilderController, TranslateController } from "./builder.controller";
import { BuilderService } from "./builder.service";
import { Translator } from "./translator";
import { DocumentBuilder } from "./document-builder";
import { DocumentController } from "./document.controller";
import { BillingModule } from "../billing/billing.module";

@Module({ imports: [BillingModule], controllers: [BuilderController, TranslateController, DocumentController], providers: [BuilderService, Translator, DocumentBuilder] })
export class BuilderModule {}
